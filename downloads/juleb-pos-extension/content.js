(() => {
    "use strict";

    const DENOMS = [200, 100, 50, 20, 10, 5];
    const DOSE_FORMS = [
        { value: "قرص", label: "قرص (Tablet)" },
        { value: "كبسولة", label: "كبسولة (Capsule)" },
        { value: "ملعقة", label: "ملعقة شراب (Spoon)" },
        { value: "شراب", label: "شراب (Syrup)" },
        { value: "قطرة", label: "قطرة (Drop)" },
        { value: "بخاخ", label: "بخّة (Spray)" },
        { value: "دهان", label: "دهان موضعي (Ointment)" },
        { value: "حقنة", label: "حقنة (Injection)" }
    ];
    const DOSE_QTYS = [
        { value: "1", label: "1" },
        { value: "2", label: "2" },
        { value: "3", label: "3" },
        { value: "0.5", label: "نصف (0.5)" },
        { value: "1.5", label: "واحدة ونصف (1.5)" },
        { value: "5", label: "5 مل" },
        { value: "10", label: "10 مل" }
    ];
    const DOSE_FREQS = [
        "مرة واحدة يومياً",
        "مرتين يومياً",
        "3 مرات يومياً",
        "4 مرات يومياً",
        "كل 4 ساعات",
        "كل 6 ساعات",
        "كل 8 ساعات",
        "كل 12 ساعة",
        "عند اللزوم"
    ];
    const DOSE_TIMINGS = [
        { value: "بعد الأكل", label: "بعد الأكل" },
        { value: "قبل الأكل", label: "قبل الأكل" },
        { value: "مع الأكل", label: "مع الطعام" },
        { value: "على الريق", label: "على الريق" },
        { value: "", label: "لا يشترط طعام" }
    ];
    const DEFAULT_WARNINGS = [
        "يحفظ بعيداً عن متناول الأطفال",
        "أكمل الجرعة الموصوفة كاملة ما لم يطلب الطبيب غير ذلك",
        "قد يسبب النعاس أو عدم التركيز، يرجى الحذر أثناء القيادة",
        "يرجى رج الزجاجة جيداً قبل الاستخدام"
    ];

    let currentModalType = null;
    let lastCheckedRouteKey = "";
    let promptedOpenKeys = new Set();
    let cachedProductFieldsMeta = null;
    let cachedBranchContext = null;
    let cachedOrderFieldsMeta = null;
    let cachedPaymentFieldsMeta = null;
    let recentScannedItems = [];

    let cachedToolbarContext = {
        serverOnline: false,
        printerOnline: false,
        activeSession: null,
        activeOpening: null,
        todayClosingRecon: null,
        posLockMode: "daily",
        currencySymbol: "ج.م",
        updateInfo: null
    };

    const TOOLBAR_GROUP_IDS = ["ops", "analytics", "tools"];
    const DEFAULT_TOOLBAR_GROUPS = {
        ops: { left: null, top: null, pinned: false, collapsed: false },
        analytics: { left: null, top: null, pinned: false, collapsed: false },
        tools: { left: null, top: null, pinned: false, collapsed: false }
    };
    let toolbarState = {
        hidden: false,
        groups: {
            ops: { ...DEFAULT_TOOLBAR_GROUPS.ops },
            analytics: { ...DEFAULT_TOOLBAR_GROUPS.analytics },
            tools: { ...DEFAULT_TOOLBAR_GROUPS.tools }
        }
    };

    let extSettings = {
        extensionEnabled: true,
        barcodeArabicFix: true,
        themeMode: "system",
        autoPromptOpen: false,
        autoBackgroundSync: false
    };

    function resolveEffectiveTheme(mode) {
        if (mode === "light" || mode === "dark") return mode;
        try {
            if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
                return "light";
            }
        } catch (_) {}
        return "dark";
    }

    function applyExtensionThemeToDom() {
        const eff = resolveEffectiveTheme(extSettings.themeMode);
        [
            "pfs-pos-overlay",
            "pfs-pos-bar-ops",
            "pfs-pos-bar-analytics",
            "pfs-pos-bar-tools",
            "pfs-pos-restore-tab",
            "pfs-pos-toast",
            "pfs-scan-banner"
        ].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.setAttribute("data-pfs-theme", eff);
        });
    }

    function removeExtensionUiFromDom() {
        closeActiveModal();
        [
            "pfs-pos-toolbar",
            "pfs-pos-bar-ops",
            "pfs-pos-bar-analytics",
            "pfs-pos-bar-tools",
            "pfs-pos-restore-tab",
            "pfs-scan-banner"
        ].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.remove();
        });
    }

    function applyExtensionEnabledState(enabled) {
        const next = enabled !== false;
        const prev = extSettings.extensionEnabled;
        extSettings.extensionEnabled = next;
        if (!next) {
            removeExtensionUiFromDom();
        } else if (prev === false) {
            handleRouteCheck(true);
        }
    }

    async function loadExtSettings() {
        try {
            const res = await sendBgMessage("GET_SETTINGS");
            if (res && res.ok && res.settings) {
                extSettings.extensionEnabled = res.settings.extensionEnabled !== false;
                extSettings.barcodeArabicFix = res.settings.barcodeArabicFix !== false;
                extSettings.themeMode = ["dark", "light", "system"].includes(res.settings.themeMode) ? res.settings.themeMode : "system";
                extSettings.autoPromptOpen = res.settings.autoPromptOpen === true;
                extSettings.autoBackgroundSync = res.settings.autoBackgroundSync === true;
            }
        } catch (_) {}
        applyExtensionThemeToDom();
    }

    function getLocalDateStr(d = new Date()) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
    }

    function getLocalTimeStr(d = new Date()) {
        return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    }

    function formatMoney(num) {
        return Number(num || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

    function sendBgMessage(type, payload = {}) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage({ type, payload }, (res) => {
                    if (chrome.runtime.lastError) {
                        resolve({ ok: false, error: chrome.runtime.lastError.message });
                        return;
                    }
                    resolve(res || { ok: false, error: "Empty response" });
                });
            } catch (err) {
                resolve({ ok: false, error: err.message });
            }
        });
    }

    function showToast(msg, isError = false) {
        const old = document.getElementById("pfs-pos-toast");
        if (old) old.remove();
        const el = document.createElement("div");
        el.id = "pfs-pos-toast";
        el.setAttribute("data-pfs-theme", resolveEffectiveTheme(extSettings.themeMode));
        el.style.borderColor = isError ? "#ef4444" : "#10b981";
        el.textContent = msg;
        document.body.appendChild(el);
        setTimeout(() => {
            if (el.parentNode) el.remove();
        }, 4200);
    }

    function isLoginPage() {
        return /\/web\/login/i.test(window.location.pathname);
    }

    function isPosUiRoute() {
        if (isLoginPage()) return false;
        const p = window.location.pathname.toLowerCase();
        const q = window.location.search.toLowerCase();
        return p.startsWith("/pos/") || q.includes("action=pos.ui") || Boolean(document.querySelector(".pos, .pos-content, .pos-topheader"));
    }

    function getQueryParam(name) {
        try {
            return new URLSearchParams(window.location.search).get(name);
        } catch (_) {
            return null;
        }
    }

    function getHashParam(name) {
        try {
            const hash = window.location.hash.replace(/^#/, "");
            return new URLSearchParams(hash).get(name);
        } catch (_) {
            return null;
        }
    }

    function getAllowedCompanyIds() {
        const raw = getQueryParam("cids") || getHashParam("cids");
        if (raw) {
            const ids = raw.split(/[,\-]/).map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
            if (ids.length > 0) return ids;
        }
        try {
            const m = document.cookie.match(/(?:^|;\s*)cids=([^;]+)/);
            if (m && m[1]) {
                const decoded = decodeURIComponent(m[1]);
                const ids = decoded.split(/[,\-]/).map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
                if (ids.length > 0) return ids;
            }
        } catch (_) {}
        return [];
    }

    function getOdooContext(extra = {}) {
        const cids = getAllowedCompanyIds();
        const ctx = { ...extra };
        if (cids.length > 0 && !ctx.allowed_company_ids) {
            ctx.allowed_company_ids = cids;
        }
        return ctx;
    }

    function parseSessionIdFromUrl() {
        const hashModel = getHashParam("model");
        const hashId = getHashParam("id");
        if (hashModel === "pos.session" && hashId && /^\d+$/.test(hashId)) {
            return Number(hashId);
        }
        const qSession = getQueryParam("session_id") || getQueryParam("pos_session_id");
        if (qSession && /^\d+$/.test(qSession)) {
            return Number(qSession);
        }
        const pathMatch = window.location.pathname.match(/\/pos\.session\/(\d+)/);
        if (pathMatch) return Number(pathMatch[1]);
        return null;
    }

    async function odooCallKw(model, method, args = [], kwargs = {}) {
        const mergedKwargs = {
            ...kwargs,
            context: getOdooContext((kwargs && kwargs.context) || {})
        };
        const res = await fetch(`/web/dataset/call_kw/${model}/${method}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                method: "call",
                params: { model, method, args, kwargs: mergedKwargs },
                id: Math.floor(Math.random() * 1e9)
            })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json.error) {
            throw new Error((json.error.data && json.error.data.message) || json.error.message || "Odoo RPC error");
        }
        return json.result;
    }

    async function resolvePosBranchContext(force = false) {
        if (cachedBranchContext && !force) return cachedBranchContext;
        const configIdParam = getQueryParam("config_id");
        let configId = configIdParam && /^\d+$/.test(configIdParam) ? Number(configIdParam) : null;
        const sessionIdParam = parseSessionIdFromUrl();
        const cids = getAllowedCompanyIds();
        const info = {
            configId,
            configName: null,
            companyId: cids[0] || null,
            warehouseId: null,
            warehouseName: null,
            locationId: null,
            locationName: null,
            branchConfigIds: configId ? [configId] : [],
            allConfigs: [],
            warehouses: []
        };

        try {
            if (!configId && sessionIdParam) {
                try {
                    const sRows = await odooCallKw("pos.session", "read", [[sessionIdParam]], { fields: ["id", "config_id"] });
                    if (Array.isArray(sRows) && sRows.length > 0 && Array.isArray(sRows[0].config_id)) {
                        configId = sRows[0].config_id[0];
                        info.configId = configId;
                    }
                } catch (_) {}
            }

            if (!configId) {
                try {
                    const openSessions = await odooCallKw("pos.session", "search_read", [
                        [["state", "in", ["opened", "opening_control", "closing_control"]]]
                    ], { fields: ["id", "config_id"], order: "id desc", limit: 3 });
                    if (Array.isArray(openSessions) && openSessions.length > 0 && Array.isArray(openSessions[0].config_id)) {
                        configId = openSessions[0].config_id[0];
                        info.configId = configId;
                    }
                } catch (_) {}
            }

            const cfgDomain = cids.length ? [["company_id", "in", cids]] : [];
            const whDomain = cids.length ? [["company_id", "in", cids]] : [];

            const [allCfgs, allWhs] = await Promise.all([
                odooCallKw("pos.config", "search_read", [cfgDomain], {
                    fields: ["id", "name", "company_id", "picking_type_id"],
                    limit: 100
                }).catch(() => []),
                odooCallKw("stock.warehouse", "search_read", [whDomain], {
                    fields: ["id", "name", "code", "lot_stock_id", "company_id"],
                    limit: 100
                }).catch(() => [])
            ]);

            const pickingTypeIds = Array.from(new Set(
                (Array.isArray(allCfgs) ? allCfgs : [])
                    .map(c => Array.isArray(c.picking_type_id) ? c.picking_type_id[0] : null)
                    .filter(Boolean)
            ));
            const ptMap = new Map();
            if (pickingTypeIds.length > 0) {
                const ptRows = await odooCallKw("stock.picking.type", "read", [pickingTypeIds], {
                    fields: ["id", "warehouse_id", "default_location_src_id"]
                }).catch(() => []);
                if (Array.isArray(ptRows)) ptRows.forEach(pt => ptMap.set(pt.id, pt));
            }

            const whMap = new Map();
            (Array.isArray(allWhs) ? allWhs : []).forEach(w => {
                const locId = Array.isArray(w.lot_stock_id) ? w.lot_stock_id[0] : null;
                const locName = Array.isArray(w.lot_stock_id) ? w.lot_stock_id[1] : null;
                const whObj = {
                    id: w.id,
                    name: w.name || `Warehouse #${w.id}`,
                    code: w.code || "",
                    locationId: locId,
                    locationName: locName
                };
                whMap.set(w.id, whObj);
                info.warehouses.push(whObj);
            });

            info.allConfigs = (Array.isArray(allCfgs) ? allCfgs : []).map(c => {
                const ptId = Array.isArray(c.picking_type_id) ? c.picking_type_id[0] : null;
                const pt = ptId ? ptMap.get(ptId) : null;
                const whId = pt && Array.isArray(pt.warehouse_id) ? pt.warehouse_id[0] : null;
                const wh = whId ? whMap.get(whId) : null;
                const locId = (pt && Array.isArray(pt.default_location_src_id) ? pt.default_location_src_id[0] : null) || (wh ? wh.locationId : null);
                const locName = (pt && Array.isArray(pt.default_location_src_id) ? pt.default_location_src_id[1] : null) || (wh ? wh.locationName : null);
                return {
                    id: c.id,
                    name: c.name,
                    companyId: Array.isArray(c.company_id) ? c.company_id[0] : null,
                    warehouseId: whId,
                    warehouseName: (pt && Array.isArray(pt.warehouse_id) ? pt.warehouse_id[1] : null) || (wh ? wh.name : null),
                    locationId: locId,
                    locationName: locName
                };
            });

            const activeCfg = (configId ? info.allConfigs.find(c => c.id === configId) : null) || info.allConfigs[0] || null;
            if (activeCfg) {
                info.configId = activeCfg.id;
                info.configName = activeCfg.name;
                if (activeCfg.companyId) info.companyId = activeCfg.companyId;
                info.warehouseId = activeCfg.warehouseId;
                info.warehouseName = activeCfg.warehouseName;
                info.locationId = activeCfg.locationId;
                info.locationName = activeCfg.locationName;

                if (activeCfg.warehouseId) {
                    info.branchConfigIds = info.allConfigs
                        .filter(c => c.warehouseId === activeCfg.warehouseId)
                        .map(c => c.id);
                } else {
                    info.branchConfigIds = [activeCfg.id];
                }
            } else if (info.warehouses.length > 0 && !info.warehouseId) {
                info.warehouseId = info.warehouses[0].id;
                info.warehouseName = info.warehouses[0].name;
                info.locationId = info.warehouses[0].locationId;
                info.locationName = info.warehouses[0].locationName;
            }
        } catch (_) {}

        cachedBranchContext = info;
        return info;
    }

    async function resolveActiveOdooSessionInfo() {
        const configIdParam = getQueryParam("config_id");
        const configId = configIdParam && /^\d+$/.test(configIdParam) ? Number(configIdParam) : null;
        const uidParam = getQueryParam("uid");
        const uid = uidParam && /^\d+$/.test(uidParam) ? Number(uidParam) : null;
        let sessionId = parseSessionIdFromUrl();

        const sessionFields = [
            "id", "name", "state", "config_id", "user_id",
            "cash_register_balance_start", "cash_register_total_entry_encoding",
            "cash_register_balance_end", "cash_register_balance_end_real",
            "total_payments_amount"
        ];

        try {
            if (sessionId) {
                const rows = await odooCallKw("pos.session", "read", [[sessionId]], { fields: sessionFields });
                if (Array.isArray(rows) && rows.length > 0) {
                    const s = rows[0];
                    return {
                        sessionId: s.id,
                        sessionName: s.name || `POS #${s.id}`,
                        state: s.state,
                        configId: Array.isArray(s.config_id) ? s.config_id[0] : (configId || null),
                        cashierName: Array.isArray(s.user_id) ? s.user_id[1] : null,
                        sessionRow: s
                    };
                }
            }

            const domains = [];
            if (configId) {
                domains.push([["config_id", "=", configId], ["state", "in", ["opened", "opening_control", "closing_control"]]]);
            }
            if (uid) {
                domains.push([["user_id", "=", uid], ["state", "in", ["opened", "opening_control", "closing_control"]]]);
            }
            domains.push([["state", "in", ["opened", "opening_control", "closing_control"]]]);

            for (const domain of domains) {
                const list = await odooCallKw("pos.session", "search_read", [domain], {
                    fields: sessionFields,
                    order: "id desc",
                    limit: 5
                });
                if (Array.isArray(list) && list.length > 0) {
                    const preferred = list.find(s => s.state === "opened" || s.state === "closing_control") || list[0];
                    return {
                        sessionId: preferred.id,
                        sessionName: preferred.name || `POS #${preferred.id}`,
                        state: preferred.state,
                        configId: Array.isArray(preferred.config_id) ? preferred.config_id[0] : configId,
                        cashierName: Array.isArray(preferred.user_id) ? preferred.user_id[1] : null,
                        sessionRow: preferred
                    };
                }
            }
        } catch (_) {}

        return {
            sessionId,
            sessionName: null,
            state: null,
            configId,
            cashierName: null,
            sessionRow: null
        };
    }

    function normalizeDigits(str) {
        if (!str) return "";
        const arabicIndic = "٠١٢٣٤٥٦٧٨٩";
        const easternIndic = "۰۱۲۳۴۵۶۷۸۹";
        return String(str)
            .replace(/[٠-٩]/g, d => String(arabicIndic.indexOf(d)))
            .replace(/[۰-۹]/g, d => String(easternIndic.indexOf(d)));
    }

    function parseNumericValue(text) {
        if (text === null || text === undefined) return null;
        const norm = normalizeDigits(String(text)).replace(/,/g, "").replace(/\s+/g, " ");
        const matches = norm.match(/-?\d+(?:\.\d+)?/g);
        if (!matches || matches.length === 0) return null;
        const val = Number(matches[matches.length - 1]);
        return Number.isFinite(val) ? val : null;
    }

    function scrapeCashSalesFromDom() {
        // 1. Check Odoo backend pos.session form fields first
        const backendTotalEl = document.querySelector("[name='cash_register_total_entry_encoding'] span, [name='cash_register_total_entry_encoding'] input, [name='cash_register_total_entry_encoding']");
        if (backendTotalEl) {
            const val = parseNumericValue(backendTotalEl.value !== undefined ? backendTotalEl.value : backendTotalEl.innerText);
            if (val !== null) {
                return { cashSales: val, method: "dom-backend-field", detail: "تم السحب من حقل صندوق الجلسة بالصفحة" };
            }
        }

        // 2. Parse Closing POS popup / table with header-aware column mapping
        const containers = document.querySelectorAll(".close-pos-popup, .modal-dialog, .o_dialog, .popup, .o_form_view");
        const roots = containers.length > 0 ? Array.from(containers) : [document.body];

        for (const root of roots) {
            const tables = root.querySelectorAll("table");
            for (const table of tables) {
                const headers = Array.from(table.querySelectorAll("thead th, tr:first-child th")).map(th => (th.innerText || "").toLowerCase().trim());
                const payColIdx = headers.findIndex(h => /(payment|payments|المدفوعات|المبيعات|المحصل|cash)/i.test(h) && !/method|طريقة/i.test(h));
                const expColIdx = headers.findIndex(h => /(expected|المتوقع)/i.test(h));
                const openColIdx = headers.findIndex(h => /(opening|الافتتاحي|البداية)/i.test(h));

                const rows = table.querySelectorAll("tbody tr, tr");
                for (const row of rows) {
                    const cells = Array.from(row.querySelectorAll("td, th"));
                    if (cells.length < 2) continue;
                    const firstText = (cells[0].innerText || "").toLowerCase().trim();
                    if (!/(cash|نقدي|كاش|النقدية)/i.test(firstText)) continue;

                    if (payColIdx >= 0 && cells[payColIdx]) {
                        const v = parseNumericValue(cells[payColIdx].innerText);
                        if (v !== null) return { cashSales: v, method: "dom-table", detail: "تم السحب من جدول الإغلاق (المدفوعات النقدية)" };
                    }
                    if (expColIdx >= 0 && cells[expColIdx]) {
                        const expV = parseNumericValue(cells[expColIdx].innerText);
                        const openV = (openColIdx >= 0 && cells[openColIdx]) ? (parseNumericValue(cells[openColIdx].innerText) || 0) : 0;
                        if (expV !== null) {
                            return { cashSales: Math.max(0, expV - openV), method: "dom-table", detail: "تم الاحتساب من المتوقع مطروحاً منه الافتتاحي" };
                        }
                    }
                    // Fallback: second cell in Cash row
                    const secondVal = parseNumericValue(cells[1].innerText);
                    if (secondVal !== null) {
                        return { cashSales: secondVal, method: "dom-table", detail: "تم السحب من صف الكاش بجدول الإغلاق" };
                    }
                }
            }

            // 3. Div-based payment-methods-overview (Odoo 16/17 OWL)
            const flexRows = root.querySelectorAll(".payment-methods-overview > div, .cash-overview > div, .d-flex, .o_row");
            for (const r of flexRows) {
                const txt = (r.innerText || "").trim();
                if (!txt || txt.length > 220) continue;
                if (/^(cash|نقدي|كاش|النقدية)\b/i.test(txt) || /(cash\s*payments|مبيعات الكاش)/i.test(txt)) {
                    const v = parseNumericValue(txt);
                    if (v !== null) return { cashSales: v, method: "dom-overview", detail: "تم السحب من ملخص طرق الدفع بالشاشة" };
                }
            }
        }

        return null;
    }

    async function extractSessionPaymentsBreakdown(sessionId) {
        if (!sessionId) return { methods: [], cashTotal: null };
        try {
            const methods = await odooCallKw("pos.payment.method", "search_read", [[]], {
                fields: ["id", "name", "is_cash_count"]
            });
            const methodMap = new Map();
            if (Array.isArray(methods)) {
                methods.forEach(m => methodMap.set(m.id, {
                    id: m.id,
                    name: m.name || `Method #${m.id}`,
                    isCash: Boolean(m.is_cash_count) || /\b(cash|نقدي|كاش|نقدية)\b/i.test(m.name || ""),
                    total: 0,
                    count: 0
                }));
            }

            const payments = await odooCallKw("pos.payment", "search_read", [
                [["session_id", "=", sessionId]]
            ], { fields: ["amount", "payment_method_id"] });

            if (!Array.isArray(payments)) return { methods: [], cashTotal: null };

            let cashTotal = 0;
            let hasCashMethod = false;
            payments.forEach(p => {
                const mid = Array.isArray(p.payment_method_id) ? p.payment_method_id[0] : p.payment_method_id;
                const mName = Array.isArray(p.payment_method_id) ? p.payment_method_id[1] : `طريقة #${mid}`;
                const amt = Number(p.amount) || 0;
                if (!methodMap.has(mid)) {
                    methodMap.set(mid, {
                        id: mid,
                        name: mName,
                        isCash: /\b(cash|نقدي|كاش|نقدية)\b/i.test(mName || ""),
                        total: 0,
                        count: 0
                    });
                }
                const entry = methodMap.get(mid);
                entry.total += amt;
                entry.count += 1;
                if (entry.isCash) {
                    hasCashMethod = true;
                    cashTotal += amt;
                }
            });

            const activeMethods = Array.from(methodMap.values()).filter(m => m.count > 0 || m.isCash);
            return {
                methods: activeMethods,
                cashTotal: (hasCashMethod || payments.length === 0) ? cashTotal : null
            };
        } catch (_) {
            return { methods: [], cashTotal: null };
        }
    }

    async function extractJulebCashSales() {
        const info = await resolveActiveOdooSessionInfo();
        let cashSales = null;
        let extractionMethod = "manual";
        let detail = "";
        let paymentBreakdown = [];

        if (info.sessionId) {
            const [ctrlRes, payRes] = await Promise.allSettled([
                odooCallKw("pos.session", "get_closing_control_data", [[info.sessionId]], {}),
                extractSessionPaymentsBreakdown(info.sessionId)
            ]);

            if (payRes.status === "fulfilled" && payRes.value) {
                paymentBreakdown = payRes.value.methods || [];
            }

            if (ctrlRes.status === "fulfilled" && ctrlRes.value && typeof ctrlRes.value === "object") {
                const ctrl = ctrlRes.value;
                const dcd = ctrl.default_cash_details;
                if (dcd && typeof dcd === "object") {
                    if (typeof dcd.payment_amount === "number") {
                        cashSales = dcd.payment_amount;
                        extractionMethod = "odoo-closing-rpc";
                        detail = "تم السحب تلقائياً من بيانات إغلاق الجلسة";
                    } else if (typeof dcd.amount === "number" && typeof dcd.opening === "number") {
                        cashSales = Math.max(0, dcd.amount - dcd.opening);
                        extractionMethod = "odoo-closing-rpc";
                        detail = "تم الاحتساب تلقائياً من صافي الصندوق المتوقع";
                    }
                }
                if (cashSales === null && Array.isArray(ctrl.other_payment_methods)) {
                    const cashMethod = ctrl.other_payment_methods.find(m => /cash|نقد|كاش/i.test(m.name || ""));
                    if (cashMethod && typeof cashMethod.amount === "number") {
                        cashSales = cashMethod.amount;
                        extractionMethod = "odoo-closing-rpc";
                        detail = `تم السحب من طريقة الدفع: ${cashMethod.name}`;
                    }
                }
            }

            if (cashSales === null && payRes.status === "fulfilled" && payRes.value && payRes.value.cashTotal !== null) {
                cashSales = payRes.value.cashTotal;
                extractionMethod = "odoo-payments-rpc";
                detail = "تم تجميع مبيعات الكاش من مدفوعات الجلسة";
            }

            if (cashSales === null && info.sessionRow) {
                const row = info.sessionRow;
                if (typeof row.cash_register_total_entry_encoding === "number") {
                    cashSales = row.cash_register_total_entry_encoding;
                    extractionMethod = "odoo-session-field";
                    detail = "تم السحب من سجل صندوق الجلسة";
                } else if (typeof row.cash_register_balance_end === "number" && typeof row.cash_register_balance_start === "number") {
                    cashSales = row.cash_register_balance_end - row.cash_register_balance_start;
                    extractionMethod = "odoo-session-field";
                    detail = "تم السحب من فرق رصيد صندوق الجلسة";
                }
            }
        }

        if (cashSales === null) {
            const scraped = scrapeCashSalesFromDom();
            if (scraped) {
                cashSales = scraped.cashSales;
                extractionMethod = scraped.method;
                detail = scraped.detail;
            }
        }

        return {
            sessionInfo: info,
            cashSales,
            extractionMethod,
            detail,
            paymentBreakdown
        };
    }

    function toOdooUtcString(dateObj) {
        if (!dateObj || isNaN(dateObj.getTime())) return "";
        return dateObj.toISOString().slice(0, 19).replace("T", " ");
    }

    function parseOdooUtcDateObj(odooDateStr) {
        if (!odooDateStr) return null;
        const iso = odooDateStr.includes("T") ? odooDateStr : odooDateStr.replace(" ", "T") + "Z";
        const d = new Date(iso);
        return isNaN(d.getTime()) ? null : d;
    }

    function formatOdooUtcToLocalTimeLabel(odooDateStr) {
        const d = parseOdooUtcDateObj(odooDateStr);
        if (!d) return "";
        return `${getLocalDateStr(d)} ${getLocalTimeStr(d)}`;
    }

    function parseOdooUtcDateToLocalStr(odooDateStr) {
        const d = parseOdooUtcDateObj(odooDateStr);
        if (!d) return odooDateStr ? String(odooDateStr).substring(0, 10) : "";
        return getLocalDateStr(d);
    }

    function addDaysToIsoDate(dateStr, deltaDays) {
        const d = new Date(`${dateStr}T12:00:00`);
        d.setDate(d.getDate() + deltaDays);
        return getLocalDateStr(d);
    }

    async function extractAllSessionsForClosing(ctx, scopeMode = "branch") {
        const [branch, activeInfo] = await Promise.all([
            resolvePosBranchContext(),
            resolveActiveOdooSessionInfo()
        ]);

        const cfgDomain = [];
        if (scopeMode === "branch" && branch && Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
            cfgDomain.push(["config_id", "in", branch.branchConfigIds]);
        }

        const todayStr = getLocalDateStr();
        const yesterdayStr = addDaysToIsoDate(todayStr, -1);
        let lookbackDateStr = yesterdayStr;
        if (ctx && ctx.lastReconDate && /^\d{4}-\d{2}-\d{2}$/.test(ctx.lastReconDate)) {
            const reconPrev = addDaysToIsoDate(ctx.lastReconDate, -1);
            if (reconPrev < lookbackDateStr) lookbackDateStr = reconPrev;
        }
        const minLookbackStr = addDaysToIsoDate(todayStr, -14);
        if (lookbackDateStr < minLookbackStr) lookbackDateStr = minLookbackStr;
        const lookbackUtc = toOdooUtcString(new Date(`${lookbackDateStr}T00:00:00`));

        const sessionFields = [
            "id", "name", "state", "config_id", "user_id", "start_at", "stop_at",
            "cash_register_balance_start", "cash_register_total_entry_encoding",
            "cash_register_balance_end", "total_payments_amount"
        ];

        const [openList, closedList, methodsList] = await Promise.all([
            odooCallKw("pos.session", "search_read", [
                [...cfgDomain, ["state", "in", ["opened", "opening_control", "closing_control"]]]
            ], { fields: sessionFields, order: "id desc", limit: 100 }).catch(() => []),
            odooCallKw("pos.session", "search_read", [
                [...cfgDomain, ["state", "=", "closed"], "|", ["stop_at", ">=", lookbackUtc], ["start_at", ">=", lookbackUtc]]
            ], { fields: sessionFields, order: "id desc", limit: 150 }).catch(() => []),
            odooCallKw("pos.payment.method", "search_read", [[]], {
                fields: ["id", "name", "is_cash_count"]
            }).catch(() => [])
        ]);

        const methodMetaMap = new Map();
        (Array.isArray(methodsList) ? methodsList : []).forEach(m => {
            methodMetaMap.set(m.id, {
                id: m.id,
                name: m.name || `طريقة #${m.id}`,
                isCash: Boolean(m.is_cash_count) || /\b(cash|نقدي|كاش|نقدية)\b/i.test(m.name || "")
            });
        });

        const sessionMap = new Map();
        [...(Array.isArray(openList) ? openList : []), ...(Array.isArray(closedList) ? closedList : [])].forEach(s => {
            if (s && s.id && !sessionMap.has(s.id)) sessionMap.set(s.id, s);
        });

        const allSessions = Array.from(sessionMap.values()).sort((a, b) => b.id - a.id);
        const allSessionIds = allSessions.map(s => s.id);

        const paymentsBySession = new Map();
        allSessionIds.forEach(id => paymentsBySession.set(id, []));

        for (let i = 0; i < allSessionIds.length; i += 80) {
            const chunk = allSessionIds.slice(i, i + 80);
            try {
                const pRows = await odooCallKw("pos.payment", "search_read", [
                    [["session_id", "in", chunk]]
                ], { fields: ["session_id", "amount", "payment_method_id"], limit: 10000 });
                if (Array.isArray(pRows)) {
                    pRows.forEach(p => {
                        const sid = Array.isArray(p.session_id) ? p.session_id[0] : p.session_id;
                        if (paymentsBySession.has(sid)) paymentsBySession.get(sid).push(p);
                    });
                }
            } catch (_) {}
        }

        const reconciledSet = new Set(
            (ctx && Array.isArray(ctx.reconciledSessionIds) ? ctx.reconciledSessionIds : []).map(Number)
        );
        const lastReconMs = (ctx && ctx.lastReconTimestamp) ? Number(ctx.lastReconTimestamp) : null;

        const enriched = [];
        for (const s of allSessions) {
            const sPays = paymentsBySession.get(s.id) || [];
            const methodsTotals = new Map();
            let cashTotal = 0;
            let nonCashTotal = 0;
            let hasCashMethod = false;

            sPays.forEach(p => {
                const mid = Array.isArray(p.payment_method_id) ? p.payment_method_id[0] : p.payment_method_id;
                const mRawName = Array.isArray(p.payment_method_id) ? p.payment_method_id[1] : `طريقة #${mid}`;
                const meta = methodMetaMap.get(mid) || {
                    id: mid,
                    name: mRawName,
                    isCash: /\b(cash|نقدي|كاش|نقدية)\b/i.test(mRawName || "")
                };
                const amt = Number(p.amount) || 0;
                if (!methodsTotals.has(meta.name)) {
                    methodsTotals.set(meta.name, { name: meta.name, isCash: meta.isCash, total: 0, count: 0 });
                }
                const entry = methodsTotals.get(meta.name);
                entry.total += amt;
                entry.count += 1;
                if (meta.isCash) {
                    hasCashMethod = true;
                    cashTotal += amt;
                } else {
                    nonCashTotal += amt;
                }
            });

            if (sPays.length === 0 && s.state !== "closed") {
                try {
                    const ctrl = await odooCallKw("pos.session", "get_closing_control_data", [[s.id]], {});
                    const dcd = ctrl && ctrl.default_cash_details;
                    if (dcd && typeof dcd.payment_amount === "number") {
                        cashTotal = dcd.payment_amount;
                        hasCashMethod = true;
                    }
                } catch (_) {}
                if (!hasCashMethod && typeof s.cash_register_total_entry_encoding === "number" && s.cash_register_total_entry_encoding !== 0) {
                    cashTotal = s.cash_register_total_entry_encoding;
                }
            }

            const refDateStr = s.stop_at || s.start_at || "";
            const refDateObj = parseOdooUtcDateObj(refDateStr);
            const refLocalDate = refDateObj ? getLocalDateStr(refDateObj) : "";
            const refMs = refDateObj ? refDateObj.getTime() : 0;
            const alreadyReconciled = reconciledSet.has(Number(s.id));

            let defaultChecked = false;
            if (!alreadyReconciled) {
                if (s.state !== "closed") {
                    defaultChecked = true;
                } else if (lastReconMs) {
                    defaultChecked = refMs > (lastReconMs - 60000);
                } else {
                    defaultChecked = refLocalDate === todayStr;
                }
            }

            enriched.push({
                id: s.id,
                name: s.name || `POS #${s.id}`,
                state: s.state,
                configId: Array.isArray(s.config_id) ? s.config_id[0] : null,
                configName: Array.isArray(s.config_id) ? s.config_id[1] : "",
                cashierName: Array.isArray(s.user_id) ? s.user_id[1] : "غير محدد",
                startAt: s.start_at || "",
                stopAt: s.stop_at || "",
                timeLabel: formatOdooUtcToLocalTimeLabel(s.stop_at || s.start_at),
                cashTotal,
                nonCashTotal,
                grandTotal: cashTotal + nonCashTotal,
                paymentCount: sPays.length,
                methods: Array.from(methodsTotals.values()),
                alreadyReconciled,
                defaultChecked
            });
        }

        // If no sessions returned by search_read, fall back to single-session extractor
        if (enriched.length === 0) {
            const single = await extractJulebCashSales();
            return {
                branchName: branch.configName || branch.warehouseName || "الفرع",
                activeInfo,
                sessions: [],
                fallbackSingle: single
            };
        }

        return {
            branchName: branch.configName || branch.warehouseName || "الفرع",
            activeInfo,
            sessions: enriched,
            fallbackSingle: null
        };
    }

    // -------------------------------------------------------------
    // 3 INDEPENDENT DRAGGABLE / COLLAPSIBLE / PINNABLE MINI-BARS
    // -------------------------------------------------------------
    async function loadToolbarState() {
        try {
            const data = await chrome.storage.local.get(["pfsToolbarState"]);
            const saved = data && data.pfsToolbarState;
            if (saved) {
                toolbarState.hidden = Boolean(saved.hidden);
                const sg = (saved.groups && typeof saved.groups === "object") ? saved.groups : {};
                TOOLBAR_GROUP_IDS.forEach(gk => {
                    const g = sg[gk] || {};
                    toolbarState.groups[gk] = {
                        left: typeof g.left === "number" ? g.left : null,
                        top: typeof g.top === "number" ? g.top : null,
                        pinned: Boolean(g.pinned),
                        collapsed: Boolean(g.collapsed)
                    };
                });
            }
        } catch (_) {}
    }

    async function saveToolbarState() {
        try {
            await chrome.storage.local.set({ pfsToolbarState: toolbarState });
        } catch (_) {}
    }

    function clampBarPosition(el, groupKey) {
        const grp = toolbarState.groups[groupKey];
        if (!el || !grp) return;
        if (grp.left === null || grp.top === null) {
            el.style.left = "";
            el.style.top = "";
            el.style.right = "";
            el.style.bottom = "";
            return;
        }
        const rect = el.getBoundingClientRect();
        const w = rect.width || 160;
        const h = rect.height || 30;
        const maxLeft = Math.max(8, window.innerWidth - w - 8);
        const maxTop = Math.max(8, window.innerHeight - h - 8);
        const left = Math.min(Math.max(8, grp.left), maxLeft);
        const top = Math.min(Math.max(8, grp.top), maxTop);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
    }

    function renderMiniGroupBar({ groupKey, barId, groupLabel, groupIcon, dotHtml = "", bodyHtml, onBindButtons }) {
        const grp = toolbarState.groups[groupKey] || DEFAULT_TOOLBAR_GROUPS[groupKey];
        let bar = document.getElementById(barId);
        if (!bar) {
            bar = document.createElement("div");
            bar.id = barId;
            bar.className = "pfs-pos-mini-bar";
            bar.dataset.group = groupKey;
            document.body.appendChild(bar);
        }
        bar.style.display = "inline-flex";
        bar.classList.toggle("pinned", Boolean(grp.pinned));
        bar.classList.toggle("collapsed", Boolean(grp.collapsed));

        bar.innerHTML = `
            <span class="pfs-drag-handle" data-role="drag" title="${grp.pinned ? "مثبّت في مكانه (اضغط 📌 لفك التثبيت)" : `اسحب لتحريك ${groupLabel}`}">⠿</span>
            ${dotHtml}
            <button type="button" class="pfs-pos-btn-mini pfs-bar-group-toggle" data-role="collapse" title="${grp.collapsed ? `فتح ${groupLabel}` : `طي ${groupLabel}`}">
                ${groupIcon} ${grp.collapsed ? `${escapeHtml(groupLabel)} ▸` : "▾"}
            </button>
            <div class="pfs-bar-group-body" style="${grp.collapsed ? "display:none;" : ""}">
                ${bodyHtml}
            </div>
            <button type="button" class="pfs-pos-btn-mini ${grp.pinned ? "active" : ""}" data-role="pin" title="${grp.pinned ? `فك تثبيت ${groupLabel}` : `تثبيت ${groupLabel} في مكانه الحالي`}">
                ${grp.pinned ? "📌" : "📍"}
            </button>
        `;

        clampBarPosition(bar, groupKey);

        const dragHandle = bar.querySelector('[data-role="drag"]');
        let isDragging = false;
        let offsetX = 0;
        let offsetY = 0;

        dragHandle.addEventListener("pointerdown", (e) => {
            if (toolbarState.groups[groupKey].pinned) return;
            isDragging = true;
            const rect = bar.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            dragHandle.setPointerCapture(e.pointerId);
            e.preventDefault();
        });

        dragHandle.addEventListener("pointermove", (e) => {
            if (!isDragging) return;
            toolbarState.groups[groupKey].left = e.clientX - offsetX;
            toolbarState.groups[groupKey].top = e.clientY - offsetY;
            clampBarPosition(bar, groupKey);
        });

        const endDrag = async () => {
            if (!isDragging) return;
            isDragging = false;
            const rect = bar.getBoundingClientRect();
            toolbarState.groups[groupKey].left = Math.round(rect.left);
            toolbarState.groups[groupKey].top = Math.round(rect.top);
            await saveToolbarState();
        };
        dragHandle.addEventListener("pointerup", endDrag);
        dragHandle.addEventListener("pointercancel", endDrag);

        bar.querySelector('[data-role="collapse"]').addEventListener("click", async () => {
            toolbarState.groups[groupKey].collapsed = !toolbarState.groups[groupKey].collapsed;
            await saveToolbarState();
            renderFloatingToolbar();
        });

        bar.querySelector('[data-role="pin"]').addEventListener("click", async () => {
            const nextPin = !toolbarState.groups[groupKey].pinned;
            toolbarState.groups[groupKey].pinned = nextPin;
            const rect = bar.getBoundingClientRect();
            toolbarState.groups[groupKey].left = Math.round(rect.left);
            toolbarState.groups[groupKey].top = Math.round(rect.top);
            await saveToolbarState();
            renderFloatingToolbar();
            showToast(nextPin ? `📌 تم تثبيت «${groupLabel}» في مكانه` : `📍 تم فك تثبيت «${groupLabel}»`);
        });

        if (typeof onBindButtons === "function") {
            onBindButtons(bar);
        }
    }

    function renderFloatingToolbar(ctxUpdate = null) {
        if (ctxUpdate) {
            cachedToolbarContext = { ...cachedToolbarContext, ...ctxUpdate };
        }
        if (extSettings.extensionEnabled === false) {
            removeExtensionUiFromDom();
            return;
        }

        const oldLegacy = document.getElementById("pfs-pos-toolbar");
        if (oldLegacy) oldLegacy.remove();

        let restoreTab = document.getElementById("pfs-pos-restore-tab");
        if (toolbarState.hidden) {
            TOOLBAR_GROUP_IDS.forEach(gk => {
                const el = document.getElementById(`pfs-pos-bar-${gk}`);
                if (el) el.style.display = "none";
            });
            if (!restoreTab) {
                restoreTab = document.createElement("button");
                restoreTab.id = "pfs-pos-restore-tab";
                restoreTab.type = "button";
                restoreTab.title = "إظهار أشرطة الصيدلية (Alt+Shift+P)";
                restoreTab.innerHTML = `<span class="pfs-pill-dot ${cachedToolbarContext.serverOnline ? "online" : "offline"}"></span><span>◀ الصيدلية</span>`;
                restoreTab.addEventListener("click", async () => {
                    toolbarState.hidden = false;
                    await saveToolbarState();
                    renderFloatingToolbar();
                });
                document.body.appendChild(restoreTab);
            } else {
                restoreTab.style.display = "inline-flex";
            }
            applyExtensionThemeToDom();
            return;
        }

        if (restoreTab) restoreTab.style.display = "none";

        const dotClass = cachedToolbarContext.serverOnline ? "online" : "offline";
        const printDot = cachedToolbarContext.printerOnline ? "🖨️✓" : "🖨️✕";
        const upd = cachedToolbarContext.updateInfo;
        const updBtnHtml = (upd && upd.updateAvailable)
            ? `<button type="button" class="pfs-pos-btn-mini warn" id="pfsBtnServerUpd" title="تحديث السيرفر (v${escapeHtml(upd.latestVersion)})">🔄 تحديث</button>`
            : "";

        const hasOpenDone = Boolean(cachedToolbarContext.activeOpening || cachedToolbarContext.activeSession);
        const todayStr = getLocalDateStr();
        const hasCloseDone = Boolean(
            cachedToolbarContext.posLockMode === "daily" &&
            cachedToolbarContext.todayClosingRecon &&
            cachedToolbarContext.todayClosingRecon.date === todayStr
        );

        const themeIcon = extSettings.themeMode === "light" ? "☀️" : (extSettings.themeMode === "dark" ? "🌙" : "💻");
        const themeTitle = extSettings.themeMode === "light"
            ? "المظهر: فاتح (اضغط للتبديل إلى النظام)"
            : extSettings.themeMode === "dark"
            ? "المظهر: داكن (اضغط للتبديل إلى فاتح)"
            : "المظهر: حسب النظام (اضغط للتبديل إلى داكن)";

        // 1) Group 1: الملصقات وفتح الشيفت وغلق الشيفت
        renderMiniGroupBar({
            groupKey: "ops",
            barId: "pfs-pos-bar-ops",
            groupLabel: "الملصقات والشيفت",
            groupIcon: "🏷️",
            bodyHtml: `
                <button type="button" class="pfs-pos-btn-mini accent" id="pfsBtnLabels" title="طباعة ملصقات الأدوية بالباركود / GTIN">🏷️ ملصقات</button>
                <button type="button" class="pfs-pos-btn-mini ${hasOpenDone ? "active" : ""}" id="pfsBtnOpenCash" title="عدّ الكاش الافتتاحي (فتح الشيفت)">${hasOpenDone ? "💰 الفتح ✓" : "💰 فتح"}</button>
                <button type="button" class="pfs-pos-btn-mini ${hasCloseDone ? "active" : ""}" id="pfsBtnCloseCash" title="عدّ النقود وتسوية غلق الشيفت (في نظام الصيدلية)">${hasCloseDone ? "🔒 الغلق ✓" : "🔒 غلق"}</button>
            `,
            onBindButtons: (bar) => {
                bar.querySelector("#pfsBtnLabels").addEventListener("click", () => openLabelPrinterModal());
                bar.querySelector("#pfsBtnOpenCash").addEventListener("click", () => openOpeningModal(true));
                bar.querySelector("#pfsBtnCloseCash").addEventListener("click", () => openClosingModal());
            }
        });

        // 2) Group 2: المبيعات وحركة الأصناف والإكسيل
        renderMiniGroupBar({
            groupKey: "analytics",
            barId: "pfs-pos-bar-analytics",
            groupLabel: "المبيعات والأصناف",
            groupIcon: "📊",
            bodyHtml: `
                <button type="button" class="pfs-pos-btn-mini accent" id="pfsBtnPayments" title="تقرير المبيعات (اليوم / الشهر / الفترات)">💳 المبيعات</button>
                <button type="button" class="pfs-pos-btn-mini accent" id="pfsBtnMovement" title="حركة الأصناف باليوم ومزامنة DataSolu">📈 حركة الأصناف</button>
                <button type="button" class="pfs-pos-btn-mini" id="pfsBtnExportExcel" title="تصدير المنتجات إلى Excel">📊 Excel</button>
            `,
            onBindButtons: (bar) => {
                bar.querySelector("#pfsBtnPayments").addEventListener("click", () => openDailyPaymentsModal());
                bar.querySelector("#pfsBtnMovement").addEventListener("click", () => openItemMovementAndSyncModal());
                bar.querySelector("#pfsBtnExportExcel").addEventListener("click", () => openProductExportModal());
            }
        });

        // 3) Group 3: الباقي (السيرفر، اللغة، الثيم، الإيقاف، الإخفاء)
        renderMiniGroupBar({
            groupKey: "tools",
            barId: "pfs-pos-bar-tools",
            groupLabel: "التحكم",
            groupIcon: "⚙️",
            dotHtml: `<span class="pfs-pill-dot ${dotClass}" title="السيرفر (${cachedToolbarContext.serverOnline ? "متصل" : "مغلق"}) | الطابعة: ${printDot}"></span>`,
            bodyHtml: `
                ${updBtnHtml}
                <button type="button" class="pfs-pos-btn-mini ${extSettings.barcodeArabicFix ? "active" : ""}" id="pfsBtnBarcodeFix" title="تصحيح لغة الباركود (عربي ← إنجليزي)">🔤 EN</button>
                <button type="button" class="pfs-pos-btn-mini" id="pfsBtnThemeCycle" title="${themeTitle}">${themeIcon}</button>
                <button type="button" class="pfs-pos-btn-mini warn" id="pfsBtnQuickPause" title="إيقاف الإضافة مؤقتاً">⏻</button>
                <button type="button" class="pfs-pos-btn-mini" id="pfsBtnHideBar" title="إخفاء الأشرطة مؤقتاً (Alt+Shift+P)">—</button>
            `,
            onBindButtons: (bar) => {
                const updBtn = bar.querySelector("#pfsBtnServerUpd");
                if (updBtn) {
                    updBtn.addEventListener("click", () => {
                        window.open((upd && upd.downloadUrl) || "https://deposit-rust-three.vercel.app/downloads/Pharmacy_Local_Server.bat", "_blank");
                    });
                }
                bar.querySelector("#pfsBtnBarcodeFix").addEventListener("click", async () => {
                    extSettings.barcodeArabicFix = !extSettings.barcodeArabicFix;
                    await sendBgMessage("SAVE_SETTINGS", { barcodeArabicFix: extSettings.barcodeArabicFix });
                    renderFloatingToolbar();
                    showToast(extSettings.barcodeArabicFix
                        ? "🔤 تم تفعيل تصحيح لغة الباركود تلقائياً (عربي ← إنجليزي)"
                        : "تم إيقاف التصحيح التلقائي للباركود");
                });
                bar.querySelector("#pfsBtnThemeCycle").addEventListener("click", async () => {
                    const order = ["dark", "light", "system"];
                    const idx = order.indexOf(extSettings.themeMode);
                    const next = order[(idx + 1) % order.length];
                    extSettings.themeMode = next;
                    applyExtensionThemeToDom();
                    await sendBgMessage("SAVE_SETTINGS", { themeMode: next });
                    renderFloatingToolbar();
                    showToast(next === "light" ? "☀️ المظهر: الوضع الفاتح" : (next === "dark" ? "🌙 المظهر: الوضع الداكن" : "💻 المظهر: حسب إعداد النظام"));
                });
                bar.querySelector("#pfsBtnQuickPause").addEventListener("click", async () => {
                    await sendBgMessage("SAVE_SETTINGS", { extensionEnabled: false });
                    applyExtensionEnabledState(false);
                    showToast("⏸️ تم إيقاف الإضافة مؤقتاً — يمكنك تشغيلها من أيقونة الإضافة بالأعلى");
                });
                bar.querySelector("#pfsBtnHideBar").addEventListener("click", async () => {
                    toolbarState.hidden = true;
                    await saveToolbarState();
                    renderFloatingToolbar();
                });
            }
        });

        applyExtensionThemeToDom();
    }

    window.addEventListener("resize", () => {
        if (toolbarState.hidden) return;
        TOOLBAR_GROUP_IDS.forEach(gk => {
            const el = document.getElementById(`pfs-pos-bar-${gk}`);
            if (el) clampBarPosition(el, gk);
        });
    });

    window.addEventListener("keydown", async (e) => {
        if (e.altKey && e.shiftKey && (e.key === "P" || e.key === "p")) {
            e.preventDefault();
            toolbarState.hidden = !toolbarState.hidden;
            await saveToolbarState();
            renderFloatingToolbar();
        }
    });

    // -------------------------------------------------------------
    // BARCODE / GTIN PARSING, PASSIVE SCANNER & LABEL PRINTING
    // -------------------------------------------------------------
    function normalizeBarcodeKey(code) {
        if (!code) return "";
        const digits = normalizeDigits(String(code)).replace(/\D/g, "");
        if (!digits) return String(code).trim().toLowerCase();
        return digits.replace(/^0+/, "") || digits;
    }

    function normalizeMedNameKey(name) {
        if (!name) return "";
        return String(name).replace(/^\[[^\]]+\]\s*/, "").toLowerCase().replace(/\s+/g, " ").trim();
    }

    function parseGs1OrBarcode(rawInput) {
        let src = String(rawInput || "");
        if (typeof window.__pfsTranslateArabicBarcode === "function" && /[\u0600-\u06FF؛،؟]/.test(src)) {
            src = window.__pfsTranslateArabicBarcode(src);
        }
        let clean = normalizeDigits(src).trim();
        if (!clean) return { raw: "", gtin: "", expiry: "", batch: "", serial: "" };

        // Strip AIM Symbology Identifiers (]d2, ]Q3, ]C1, ]e0, etc.)
        clean = clean.replace(/^\][A-Za-z][0-9A-Za-z]/, "");
        // Normalize FNC1 / GS markers to ASCII 29 (\u001d)
        clean = clean.replace(/(\u001d|\x1d|\x1e|<GS>|\{GS\}|<FNC1>|\[FNC1\]|\^\])/gi, "\u001d");
        clean = clean.replace(/^\u001d+/, "").trim();

        if (/https?:\/\/|\?/i.test(clean)) {
            const urlMatch = clean.match(/(?:[?&]|gtin[=/])([0-9]{8,14})/i);
            if (urlMatch) {
                const expMatch = clean.match(/(?:exp|expiry|17)[=/]([0-9]{4,6})/i);
                const batchMatch = clean.match(/(?:batch|lot|10)[=/]([A-Za-z0-9_-]+)/i);
                const snMatch = clean.match(/(?:sn|serial|21)[=/]([A-Za-z0-9_-]+)/i);
                let expiry = "";
                if (expMatch && expMatch[1].length >= 4) {
                    expiry = `20${expMatch[1].slice(0, 2)}-${expMatch[1].slice(2, 4)}`;
                }
                return {
                    raw: clean,
                    gtin: urlMatch[1],
                    expiry,
                    batch: batchMatch ? batchMatch[1] : "",
                    serial: snMatch ? snMatch[1] : ""
                };
            }
        }

        if (clean.includes("(01)") || (clean.includes("(") && clean.includes(")"))) {
            const mGtin = clean.match(/\(01\)(\d{8,14})/);
            const mExp = clean.match(/\(17\)(\d{4,6})/);
            const mBatch = clean.match(/\(10\)([^\(\u001d]+)/);
            const mSerial = clean.match(/\(21\)([^\(\u001d]+)/);
            let expiry = "";
            if (mExp) {
                expiry = `20${mExp[1].slice(0, 2)}-${mExp[1].slice(2, 4)}`;
            }
            if (mGtin) {
                return {
                    raw: clean,
                    gtin: mGtin[1],
                    expiry,
                    batch: mBatch ? mBatch[1].trim() : "",
                    serial: mSerial ? mSerial[1].trim() : ""
                };
            }
        }

        const unparen = clean.replace(/[\(\)\"\']/g, "").trim();
        if (/^01\d{14}/.test(unparen) && unparen.length >= 16) {
            const gtin = unparen.slice(2, 16);
            let rest = unparen.slice(16);
            let expiry = "";
            let batch = "";
            let serial = "";
            while (rest.length > 0) {
                rest = rest.replace(/^\u001d+/, "");
                if (!rest) break;
                if (rest.startsWith("17") && rest.length >= 8 && /^\d{6}/.test(rest.slice(2, 8))) {
                    expiry = `20${rest.slice(2, 4)}-${rest.slice(4, 6)}`;
                    rest = rest.slice(8);
                } else if (rest.startsWith("10")) {
                    const gsIdx = rest.indexOf("\u001d", 2);
                    if (gsIdx !== -1) {
                        batch = rest.slice(2, gsIdx).trim();
                        rest = rest.slice(gsIdx + 1);
                    } else {
                        batch = rest.slice(2).trim();
                        rest = "";
                    }
                } else if (rest.startsWith("21")) {
                    const gsIdx = rest.indexOf("\u001d", 2);
                    if (gsIdx !== -1) {
                        serial = rest.slice(2, gsIdx).trim();
                        rest = rest.slice(gsIdx + 1);
                    } else {
                        serial = rest.slice(2).trim();
                        rest = "";
                    }
                } else {
                    const gsIdx = rest.indexOf("\u001d");
                    if (gsIdx !== -1) rest = rest.slice(gsIdx + 1);
                    else break;
                }
            }
            return { raw: clean, gtin, expiry, batch, serial };
        }

        const digits = unparen.replace(/\D/g, "");
        return {
            raw: clean,
            gtin: digits.length >= 8 ? digits : clean,
            expiry: "",
            batch: "",
            serial: ""
        };
    }

    async function discoverProductFields() {
        if (cachedProductFieldsMeta) return cachedProductFieldsMeta;
        try {
            const fields = await odooCallKw("product.product", "fields_get", [], {
                attributes: ["string", "type", "relation"]
            });
            const keys = Object.keys(fields || {});
            const isCharField = (k) => fields[k] && fields[k].type === "char";
            const isNumericField = (k) => fields[k] && (fields[k].type === "float" || fields[k].type === "monetary");
            const isRelField = (k) => fields[k] && (fields[k].type === "one2many" || fields[k].type === "many2many") && fields[k].relation;
            const badMetaPattern = /(?:name|desc|status|state|date|price|type|unit|uom|company|category|manufacturer|agent|active|flag|is_|has_)/i;

            const gtinPrimaryFields = keys.filter(k => isCharField(k) && /(?:gtin|ean13|ean|gs1)/i.test(k) && !badMetaPattern.test(k));
            const gtinSecondaryFields = keys.filter(k => isCharField(k) && /(?:sfda|moh_code|nphies|drug_code|national_code|rsd)/i.test(k) && !badMetaPattern.test(k) && !gtinPrimaryFields.includes(k));
            const gtinCandidates = [...gtinPrimaryFields, ...gtinSecondaryFields];

            const costCandidates = keys.filter(k => isNumericField(k) && (k === "standard_price" || /purchase_price|cost_price/i.test(k)));
            if (costCandidates.includes("standard_price")) {
                costCandidates.sort((a, b) => (a === "standard_price" ? -1 : b === "standard_price" ? 1 : 0));
            }

            const barcodeRelationFields = keys
                .filter(k => isRelField(k) && (/(?:barcode|gtin)/i.test(k) || /(?:barcode|gtin)/i.test(fields[k].relation)))
                .filter(k => fields[k].relation !== "product.packaging")
                .map(k => ({ field: k, relation: fields[k].relation }));

            cachedProductFieldsMeta = {
                allKeys: new Set(keys),
                gtinPrimaryFields,
                gtinSecondaryFields,
                gtinFields: gtinCandidates,
                costFields: costCandidates,
                barcodeRelationFields,
                hasPackaging: keys.includes("packaging_ids"),
                rawFields: fields || {}
            };
            return cachedProductFieldsMeta;
        } catch (_) {
            cachedProductFieldsMeta = {
                allKeys: new Set(["id", "name", "default_code", "barcode", "lst_price", "standard_price", "qty_available", "product_tmpl_id"]),
                gtinPrimaryFields: [],
                gtinSecondaryFields: [],
                gtinFields: [],
                costFields: ["standard_price"],
                barcodeRelationFields: [],
                hasPackaging: false,
                rawFields: {}
            };
            return cachedProductFieldsMeta;
        }
    }

    async function lookupOdooProductByCodeOrName({ code = "", name = "", batch = "" }) {
        const meta = await discoverProductFields();
        const selectFields = ["id", "name", "default_code", "barcode", "lst_price", ...meta.gtinFields].filter(f => meta.allKeys.has(f));

        const cleanCode = normalizeDigits(code).trim();
        const codeVariants = new Set();
        if (cleanCode) {
            codeVariants.add(cleanCode);
            const digitsOnly = cleanCode.replace(/\D/g, "");
            if (digitsOnly) {
                codeVariants.add(digitsOnly);
                if (digitsOnly.length === 14 && digitsOnly.startsWith("0")) codeVariants.add(digitsOnly.slice(1));
                if (digitsOnly.length === 13) codeVariants.add("0" + digitsOnly);
            }
        }

        try {
            if (codeVariants.size > 0) {
                const codeArr = Array.from(codeVariants);
                const searchFields = ["barcode", "default_code", ...meta.gtinFields].filter(f => meta.allKeys.has(f));
                const domain = [];
                for (let i = 0; i < searchFields.length - 1; i++) domain.push("|");
                searchFields.forEach(f => domain.push([f, "in", codeArr]));

                const rows = await odooCallKw("product.product", "search_read", [domain], { fields: selectFields, limit: 5 });
                if (Array.isArray(rows) && rows.length > 0) return rows[0];

                // Fallback 1: product.packaging barcode
                try {
                    const packRows = await odooCallKw("product.packaging", "search_read", [[["barcode", "in", codeArr]]], {
                        fields: ["product_id", "barcode"],
                        limit: 3
                    });
                    if (Array.isArray(packRows) && packRows.length > 0 && Array.isArray(packRows[0].product_id)) {
                        const prodRows = await odooCallKw("product.product", "read", [[packRows[0].product_id[0]]], { fields: selectFields });
                        if (Array.isArray(prodRows) && prodRows.length > 0) return prodRows[0];
                    }
                } catch (_) {}

                // Fallback 2: GS1 batch/lot lookup
                if (batch) {
                    for (const lotModel of ["stock.lot", "stock.production.lot"]) {
                        try {
                            const lotRows = await odooCallKw(lotModel, "search_read", [[["name", "=", batch]]], {
                                fields: ["product_id"],
                                limit: 2
                            });
                            if (Array.isArray(lotRows) && lotRows.length > 0 && Array.isArray(lotRows[0].product_id)) {
                                const prodRows = await odooCallKw("product.product", "read", [[lotRows[0].product_id[0]]], { fields: selectFields });
                                if (Array.isArray(prodRows) && prodRows.length > 0) return prodRows[0];
                            }
                        } catch (_) {}
                    }
                }
            }

            if (name && name.trim()) {
                const cleanName = name.replace(/^\[[^\]]+\]\s*/, "").trim();
                const rows = await odooCallKw("product.product", "search_read", [[["name", "ilike", cleanName]]], { fields: selectFields, limit: 5 });
                if (Array.isArray(rows) && rows.length > 0) return rows[0];
            }
        } catch (_) {}
        return null;
    }

    async function extractPosCartProducts() {
        const lineEls = document.querySelectorAll(".orderline, .order-container .orderline, ul.orderlines > li");
        const domItems = [];
        const seenNames = new Set();

        lineEls.forEach(el => {
            const nameEl = el.querySelector(".product-name, .product-name span, .name");
            const qtyEl = el.querySelector(".info .qty, .qty, em");
            let name = nameEl ? (nameEl.innerText || nameEl.textContent || "").trim() : "";
            if (!name) {
                const full = (el.innerText || "").trim().split("\n")[0] || "";
                name = full.trim();
            }
            name = name.replace(/^\[[^\]]+\]\s*/, "").trim();
            if (!name || seenNames.has(name)) return;
            seenNames.add(name);
            const qty = qtyEl ? (parseNumericValue(qtyEl.innerText || qtyEl.textContent) || 1) : 1;
            domItems.push({ name, qty, barcode: "", gtin: "", default_code: "" });
        });

        if (domItems.length === 0) return [];

        try {
            const meta = await discoverProductFields();
            const selectFields = ["id", "name", "default_code", "barcode", "lst_price", ...meta.gtinFields].filter(f => meta.allKeys.has(f));
            const names = domItems.map(i => i.name);
            const rows = await odooCallKw("product.product", "search_read", [[["name", "in", names]]], {
                fields: selectFields,
                limit: names.length * 2
            });
            if (Array.isArray(rows)) {
                const byName = new Map();
                rows.forEach(r => byName.set(normalizeMedNameKey(r.name), r));
                domItems.forEach(item => {
                    const match = byName.get(normalizeMedNameKey(item.name));
                    if (match) {
                        item.productId = match.id;
                        item.barcode = match.barcode || "";
                        item.default_code = match.default_code || "";
                        item.price = match.lst_price;
                        for (const gf of meta.gtinFields) {
                            if (match[gf]) {
                                item.gtin = String(match[gf]);
                                break;
                            }
                        }
                        if (!item.gtin && item.barcode) item.gtin = item.barcode;
                    }
                });
            }
        } catch (_) {}

        return domItems;
    }

    async function fetchLastSoldOrderItems() {
        const branch = await resolvePosBranchContext();
        const domain = [["state", "in", ["paid", "done", "invoiced"]]];
        if (branch && branch.configId) domain.push(["config_id", "=", branch.configId]);

        const orders = await odooCallKw("pos.order", "search_read", [domain], {
            fields: ["id", "name", "pos_reference", "lines"],
            order: "id desc",
            limit: 1
        });
        if (!Array.isArray(orders) || orders.length === 0 || !Array.isArray(orders[0].lines) || orders[0].lines.length === 0) {
            return [];
        }

        const lines = await odooCallKw("pos.order.line", "read", [orders[0].lines], {
            fields: ["product_id", "full_product_name", "qty"]
        });
        if (!Array.isArray(lines) || lines.length === 0) return [];

        const prodIds = lines.map(l => Array.isArray(l.product_id) ? l.product_id[0] : null).filter(Boolean);
        const meta = await discoverProductFields();
        const selectFields = ["id", "name", "default_code", "barcode", "lst_price", ...meta.gtinFields].filter(f => meta.allKeys.has(f));
        const prodMap = new Map();
        if (prodIds.length > 0) {
            const prods = await odooCallKw("product.product", "read", [prodIds], { fields: selectFields });
            if (Array.isArray(prods)) prods.forEach(p => prodMap.set(p.id, p));
        }

        return lines.map(l => {
            const pid = Array.isArray(l.product_id) ? l.product_id[0] : null;
            const prod = pid ? prodMap.get(pid) : null;
            let gtin = "";
            if (prod) {
                for (const gf of meta.gtinFields) {
                    if (prod[gf]) { gtin = String(prod[gf]); break; }
                }
                if (!gtin && prod.barcode) gtin = prod.barcode;
            }
            return {
                productId: pid,
                name: (prod && prod.name) || l.full_product_name || "صنف",
                barcode: (prod && prod.barcode) || "",
                gtin,
                default_code: (prod && prod.default_code) || "",
                qty: Number(l.qty) || 1
            };
        });
    }

    function normalizeCatalogEntry(entry) {
        if (!entry || typeof entry !== "object") return null;
        return {
            gtin: String(entry.gtin || entry.barcode || entry.g || "").trim(),
            nameAr: String(entry.nameAr || entry.ar || "").trim(),
            nameEn: String(entry.nameEn || entry.name || entry.en || "").trim(),
            form: String(entry.form || entry.f || "قرص").trim()
        };
    }

    function extractNameVariants(name) {
        const clean = String(name || "").replace(/^\[[^\]]+\]\s*/, "").trim();
        if (!clean) return [];
        const set = new Set();
        const normFull = normalizeMedNameKey(clean);
        if (normFull) set.add(normFull);
        clean.split(/\s*[-|\/]\s*/).forEach(part => {
            const n = normalizeMedNameKey(part);
            if (n && n.length >= 3) set.add(n);
        });
        return Array.from(set);
    }

    function extractCoreNameAndNums(name) {
        const clean = normalizeMedNameKey(name)
            .replace(/\b\d+\s*(?:tabs?|tablets?|caps?|capsules?|sachets?|pcs?|supps?|amps?|vials?|bottles?|box|s)\b/gi, " ")
            .replace(/\b\d+\s*\*\s*\d+[a-z]*\b/gi, " ");
        const nums = (clean.match(/\d+(?:\.\d+)?/g) || []).sort();
        const core = clean
            .replace(/[^a-z\u0600-\u06FF\s]/gi, " ")
            .replace(/\b(?:mg|mcg|gm|ml|iu|tab|tabs|cap|caps|syrp|syrup|susp|drop|drops|cream|oint|gel|spray)\b/gi, " ")
            .replace(/\s+/g, " ")
            .trim();
        return { core, nums };
    }

    function isCoreNameStrengthMatch(nameA, nameB) {
        const a = extractCoreNameAndNums(nameA);
        const b = extractCoreNameAndNums(nameB);
        if (!a.core || !b.core || a.core.length < 4 || b.core.length < 4) return false;
        if (a.core !== b.core) return false;
        if (a.nums.length !== b.nums.length) return false;
        return a.nums.every((v, i) => v === b.nums[i]);
    }

    function findCatalogMedicineForItem(item, labelData) {
        const rawParsed = item && item.raw ? parseGs1OrBarcode(item.raw) : null;
        const itemCodeKeys = [
            item && item.gtin,
            item && item.barcode,
            item && item.default_code,
            rawParsed && rawParsed.gtin
        ].map(normalizeBarcodeKey).filter(Boolean);

        const customList = (labelData && Array.isArray(labelData.customMedicines)) ? labelData.customMedicines : [];
        const catalogList = (labelData && Array.isArray(labelData.medicineCatalog)) ? labelData.medicineCatalog : [];
        const allMeds = [...customList, ...catalogList];

        if (itemCodeKeys.length > 0) {
            for (const rawMed of allMeds) {
                const m = normalizeCatalogEntry(rawMed);
                if (!m || !m.gtin) continue;
                if (itemCodeKeys.includes(normalizeBarcodeKey(m.gtin))) return m;
            }
        }

        const itemVariants = extractNameVariants((item && (item.name || item.medicineName)) || "");
        if (itemVariants.length > 0) {
            for (const rawMed of allMeds) {
                const m = normalizeCatalogEntry(rawMed);
                if (!m) continue;
                const medVariants = [
                    ...extractNameVariants(m.nameEn),
                    ...extractNameVariants(m.nameAr)
                ];
                if (itemVariants.some(v => medVariants.includes(v))) return m;
            }
        }
        return null;
    }

    function matchRecipeFromList(list, itemCodeKeys, candidateNames) {
        if (!Array.isArray(list) || list.length === 0) return null;

        // 1. Exact GTIN / barcode match
        if (itemCodeKeys.length > 0) {
            for (const rec of list) {
                if (!rec || typeof rec !== "object") continue;
                const recKeys = [rec.gtin, rec.barcode].map(normalizeBarcodeKey).filter(Boolean);
                if (itemCodeKeys.some(k => recKeys.includes(k))) return rec;
            }
        }

        const candidateVariants = new Set();
        candidateNames.forEach(n => extractNameVariants(n).forEach(v => candidateVariants.add(v)));

        // 2. Exact normalized full or Arabic/English split-half name match
        if (candidateVariants.size > 0) {
            for (const rec of list) {
                if (!rec || typeof rec !== "object") continue;
                const recVariants = extractNameVariants(rec.medicineName || rec.nameEn || rec.nameAr);
                if (recVariants.some(rv => candidateVariants.has(rv))) return rec;
            }
        }

        // 3. Strength-safe core-name match (ignoring pack counts like 20TAB vs 24TAB while preserving mg/mcg/%)
        for (const rec of list) {
            if (!rec || typeof rec !== "object") continue;
            const recName = rec.medicineName || rec.nameEn || rec.nameAr;
            if (!recName) continue;
            if (candidateNames.some(cn => isCoreNameStrengthMatch(cn, recName))) return rec;
        }

        return null;
    }

    function findLabelSiteInfo(item, labelData) {
        const pinnedList = (labelData && Array.isArray(labelData.pinnedRecipes)) ? labelData.pinnedRecipes : [];
        const historyList = (labelData && Array.isArray(labelData.printHistory)) ? labelData.printHistory : [];
        const rawParsed = item && item.raw ? parseGs1OrBarcode(item.raw) : null;

        const itemCodeKeys = [
            item && item.gtin,
            item && item.barcode,
            item && item.default_code,
            rawParsed && rawParsed.gtin
        ].map(normalizeBarcodeKey).filter(Boolean);

        const catalogMed = findCatalogMedicineForItem(item, labelData);
        const candidateNames = [];
        if (item && (item.name || item.medicineName)) candidateNames.push(item.name || item.medicineName);
        if (catalogMed) {
            if (catalogMed.nameEn) candidateNames.push(catalogMed.nameEn);
            if (catalogMed.nameAr) candidateNames.push(catalogMed.nameAr);
            if (catalogMed.nameAr && catalogMed.nameEn) candidateNames.push(`${catalogMed.nameAr} - ${catalogMed.nameEn}`);
        }

        const pinned = matchRecipeFromList(pinnedList, itemCodeKeys, candidateNames);
        const historyRecipe = pinned ? null : matchRecipeFromList(historyList, itemCodeKeys, candidateNames);

        return { pinned, historyRecipe, catalogMed };
    }

    function findPinnedRecipe(item, labelData) {
        return findLabelSiteInfo(item, labelData).pinned;
    }

    function buildArabicInstructions({ doseForm, doseQty, doseFreq, doseTiming, doseDuration }) {
        let qtyTxt = String(doseQty || "1");
        if (qtyTxt === "0.5") qtyTxt = "نصف";
        else if (qtyTxt === "1.5") qtyTxt = "واحدة ونصف";

        let unit = doseForm || "قرص";
        if (doseForm === "ملعقة") unit = "ملعقة";
        else if (doseForm === "شراب") unit = "مل";

        const parts = [`تؤخذ ${qtyTxt} ${unit}`, doseFreq || "مرة واحدة يومياً"];
        if (doseTiming) parts.push(doseTiming);
        if (doseDuration && Number(doseDuration) > 0) parts.push(`لمدة ${doseDuration} أيام`);
        return parts.join(" — ");
    }

    function wrapCanvasLines(ctx, text, maxWidth) {
        const words = String(text || "").split(/\s+/).filter(Boolean);
        const lines = [];
        let cur = "";
        for (const w of words) {
            const test = cur ? `${cur} ${w}` : w;
            if (ctx.measureText(test).width > maxWidth && cur) {
                lines.push(cur);
                cur = w;
            } else {
                cur = test;
            }
        }
        if (cur) lines.push(cur);
        return lines;
    }

    function renderLabelToMonochromePng(labelRecord, labelSettings = {}) {
        const widthMm = Number(labelSettings.labelWidth) || 101.6;
        const heightMm = Number(labelSettings.labelHeight) || 50.8;
        const pxW = Math.round((widthMm / 25.4) * 300);
        const pxH = Math.round((heightMm / 25.4) * 300);

        const canvas = document.createElement("canvas");
        canvas.width = pxW;
        canvas.height = pxH;
        const ctx = canvas.getContext("2d");

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, pxW, pxH);
        ctx.fillStyle = "#000000";

        const padX = Math.round(pxW * 0.035);
        const contentW = pxW - padX * 2;
        let y = Math.round(pxH * 0.06);

        const pharmName = labelSettings.pharmacyName || "صيدلية الشفاء الحديثة";
        const pharmBranch = labelSettings.pharmacyBranch || "";

        ctx.textAlign = "right";
        ctx.direction = "rtl";
        ctx.font = `bold ${Math.round(pxH * 0.075)}px "Cairo", "Tajawal", Tahoma, Arial`;
        ctx.fillText(pharmName, pxW - padX, y + Math.round(pxH * 0.06));

        ctx.textAlign = "left";
        ctx.font = `bold ${Math.round(pxH * 0.055)}px Tahoma, Arial`;
        ctx.fillText("Rx وصفة طبية", padX, y + Math.round(pxH * 0.055));

        y += Math.round(pxH * 0.085);
        if (pharmBranch) {
            ctx.textAlign = "right";
            ctx.font = `600 ${Math.round(pxH * 0.048)}px "Cairo", Tahoma, Arial`;
            ctx.fillText(pharmBranch, pxW - padX, y + Math.round(pxH * 0.035));
            y += Math.round(pxH * 0.065);
        }

        ctx.fillRect(padX, y, contentW, 3);
        y += Math.round(pxH * 0.045);

        if (labelRecord.patientName && labelRecord.patientName.trim()) {
            ctx.textAlign = "right";
            ctx.font = `bold ${Math.round(pxH * 0.058)}px "Cairo", Tahoma, Arial`;
            ctx.fillText(`المريض: ${labelRecord.patientName.trim()}`, pxW - padX, y + Math.round(pxH * 0.04));
            y += Math.round(pxH * 0.075);
        }

        ctx.textAlign = "left";
        ctx.direction = "ltr";
        ctx.font = `bold ${Math.round(pxH * 0.082)}px Arial, Tahoma`;
        const medLines = wrapCanvasLines(ctx, `R/ ${labelRecord.medicineName || ""}`, contentW);
        medLines.slice(0, 2).forEach(line => {
            ctx.fillText(line, padX, y + Math.round(pxH * 0.06));
            y += Math.round(pxH * 0.085);
        });

        ctx.fillRect(padX, y + 4, contentW, 2);
        y += Math.round(pxH * 0.055);

        ctx.textAlign = "right";
        ctx.direction = "rtl";
        ctx.font = `800 ${Math.round(pxH * 0.088)}px "Cairo", "Tajawal", Tahoma, Arial`;
        const instLines = wrapCanvasLines(ctx, labelRecord.instructions || "", contentW);
        instLines.slice(0, 2).forEach(line => {
            ctx.fillText(line, pxW - padX, y + Math.round(pxH * 0.065));
            y += Math.round(pxH * 0.095);
        });

        const p = labelRecord.pictograms || {};
        const times = [];
        if (p.morning) times.push("الصباح");
        if (p.noon) times.push("الظهر");
        if (p.evening) times.push("المساء");
        if (p.bedtime) times.push("قبل النوم");
        if (times.length > 0) {
            ctx.font = `bold ${Math.round(pxH * 0.054)}px "Cairo", Tahoma, Arial`;
            ctx.fillText(`الأوقات: ${times.join(" • ")}`, pxW - padX, y + Math.round(pxH * 0.045));
            y += Math.round(pxH * 0.075);
        }

        const warns = Array.isArray(labelRecord.warnings) && labelRecord.warnings.length > 0
            ? labelRecord.warnings.join(" | ")
            : "يحفظ بعيداً عن متناول الأطفال";
        ctx.font = `600 ${Math.round(pxH * 0.046)}px "Cairo", Tahoma, Arial`;
        const warnLines = wrapCanvasLines(ctx, `تنبيه: ${warns}`, contentW);
        warnLines.slice(0, 2).forEach(line => {
            ctx.fillText(line, pxW - padX, y + Math.round(pxH * 0.04));
            y += Math.round(pxH * 0.06);
        });

        const footerY = pxH - Math.round(pxH * 0.045);
        ctx.fillRect(padX, footerY - Math.round(pxH * 0.065), contentW, 2);
        ctx.textAlign = "right";
        ctx.direction = "rtl";
        ctx.font = `bold ${Math.round(pxH * 0.046)}px "Cairo", Tahoma, Arial`;
        const expTxt = labelRecord.expiryDate ? ` | انتهاء: ${labelRecord.expiryDate}` : "";
        ctx.fillText(`تاريخ الصرف: ${getLocalDateStr()}${expTxt}`, pxW - padX, footerY);

        if (labelRecord.gtin || labelRecord.barcode) {
            ctx.textAlign = "left";
            ctx.direction = "ltr";
            ctx.font = `bold ${Math.round(pxH * 0.044)}px Tahoma, Arial`;
            ctx.fillText(String(labelRecord.gtin || labelRecord.barcode), padX, footerY);
        }

        const imgData = ctx.getImageData(0, 0, pxW, pxH);
        const px = imgData.data;
        for (let i = 0; i < px.length; i += 4) {
            const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
            if (lum < 190) {
                px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255;
            } else {
                px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = 0;
            }
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas.toDataURL("image/png");
    }

    async function printLabelRecords(records, labelSettings) {
        if (!records || records.length === 0) return { ok: false, error: "لا توجد ملصقات للطباعة" };
        const width_mm = Number(labelSettings.labelWidth) || 101.6;
        const height_mm = Number(labelSettings.labelHeight) || 50.8;
        const images = records.map(rec => renderLabelToMonochromePng(rec, labelSettings));
        return await sendBgMessage("PRINT_LABEL_IMAGES", {
            images,
            image: images[0],
            width_mm,
            height_mm
        });
    }

    function recordRecentScannedItem(item) {
        if (!item) return;
        const k = normalizeBarcodeKey(item.gtin || item.barcode) || normalizeMedNameKey(item.name);
        recentScannedItems = recentScannedItems.filter(it =>
            (normalizeBarcodeKey(it.gtin || it.barcode) || normalizeMedNameKey(it.name)) !== k
        );
        recentScannedItems.unshift(item);
        if (recentScannedItems.length > 15) recentScannedItems.pop();
    }

    function showScanBanner(item, siteInfoOrPinned, labelData, labelSettings) {
        const old = document.getElementById("pfs-scan-banner");
        if (old) old.remove();

        const siteInfo = (siteInfoOrPinned && ("pinned" in siteInfoOrPinned || "historyRecipe" in siteInfoOrPinned || "catalogMed" in siteInfoOrPinned))
            ? siteInfoOrPinned
            : { pinned: siteInfoOrPinned || null, historyRecipe: null, catalogMed: null };

        const pinned = siteInfo.pinned;
        const historyRecipe = siteInfo.historyRecipe;
        const catalogMed = siteInfo.catalogMed;
        const directRecipe = pinned || historyRecipe;

        let titleColor = "#fcd34d";
        let titleText = `💊 صنف جديد (غير مثبّت): ${escapeHtml(item.name)}`;
        if (pinned) {
            titleColor = "#6ee7b7";
            titleText = `📌 صنف مثبّت: ${escapeHtml(item.name)}`;
        } else if (historyRecipe) {
            titleColor = "#38bdf8";
            titleText = `📜 محفوظة في سجل موقع الوصفات: ${escapeHtml(item.name)}`;
        } else if (catalogMed) {
            titleColor = "#fcd34d";
            titleText = `💊 معرّف من موقع الوصفات (${escapeHtml(catalogMed.form || "قرص")}): ${escapeHtml(item.name)}`;
        }

        const banner = document.createElement("div");
        banner.id = "pfs-scan-banner";
        banner.innerHTML = `
            <div style="flex:1;min-width:190px;">
                <div style="font-size:13px;font-weight:800;color:${titleColor};">
                    ${titleText}
                </div>
                <div style="font-size:11.5px;color:#94a3b8;direction:ltr;text-align:right;">
                    ${escapeHtml(item.gtin || item.barcode || "")}${directRecipe && directRecipe.instructions ? ` — ${escapeHtml(directRecipe.instructions)}` : ""}
                </div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
                ${pinned
                    ? `<button type="button" class="pfs-pos-btn-mini active" id="pfsScanBannerPrint">🖨️ طباعة مباشرة</button>`
                    : historyRecipe
                        ? `<button type="button" class="pfs-pos-btn-mini active" id="pfsScanBannerPrint">🖨️ طباعة بنفس الجرعة</button>
                           <button type="button" class="pfs-pos-btn-mini accent" id="pfsScanBannerDose">📝 تعديل/تثبيت</button>`
                        : `<button type="button" class="pfs-pos-btn-mini accent" id="pfsScanBannerDose">📝 اختيار الجرعة</button>`}
                <button type="button" class="pfs-pos-btn-mini" id="pfsScanBannerClose">✕</button>
            </div>
        `;

        document.body.appendChild(banner);
        const timer = setTimeout(() => { if (banner.parentNode) banner.remove(); }, 12000);

        banner.querySelector("#pfsScanBannerClose").addEventListener("click", () => {
            clearTimeout(timer);
            banner.remove();
        });

        const printBtn = banner.querySelector("#pfsScanBannerPrint");
        if (printBtn && directRecipe) {
            printBtn.addEventListener("click", async () => {
                clearTimeout(timer);
                const res = await printLabelRecords([{
                    ...directRecipe,
                    medicineName: item.labelSiteName || directRecipe.medicineName || item.name,
                    gtin: item.gtin || directRecipe.gtin,
                    barcode: item.barcode || directRecipe.barcode,
                    expiryDate: item.expiry || directRecipe.expiryDate
                }], labelSettings);
                if (res && res.ok) {
                    showToast(`🖨️ تمت طباعة (${item.name}) مباشرة`);
                    banner.remove();
                } else {
                    showToast(`فشلت الطباعة: ${(res && res.error) || ""}`, true);
                }
            });
        }

        const doseBtn = banner.querySelector("#pfsScanBannerDose");
        if (doseBtn) {
            doseBtn.addEventListener("click", () => {
                clearTimeout(timer);
                banner.remove();
                openLabelPrinterModal(item.gtin || item.barcode || item.raw || item.name);
            });
        }
    }

    async function handlePassiveBarcodeOrGtinScan(rawCode) {
        if (!rawCode || isLoginPage()) return;
        const parsed = parseGs1OrBarcode(rawCode);
        const code = parsed.gtin || parsed.raw;
        if (!code || code.length < 6) return;

        const [labelRes, odooProd] = await Promise.all([
            sendBgMessage("GET_LABEL_DATA"),
            lookupOdooProductByCodeOrName({ code, batch: parsed.batch })
        ]);
        const labelData = (labelRes && labelRes.data) || { pinnedRecipes: [], customMedicines: [], medicineCatalog: [], printHistory: [], settings: {} };
        const labelSettings = labelData.settings || {};

        const baseItem = {
            raw: rawCode,
            productId: odooProd ? odooProd.id : null,
            name: (odooProd && odooProd.name) || "",
            barcode: (odooProd && odooProd.barcode) || code,
            gtin: code,
            default_code: (odooProd && odooProd.default_code) || "",
            expiry: parsed.expiry || "",
            qty: 1
        };

        const siteInfo = findLabelSiteInfo(baseItem, labelData);
        const cat = siteInfo.catalogMed;
        const catDisplayName = cat
            ? (cat.nameAr && cat.nameEn && cat.nameAr !== cat.nameEn ? `${cat.nameAr} - ${cat.nameEn}` : (cat.nameEn || cat.nameAr))
            : "";

        const item = {
            ...baseItem,
            name: baseItem.name || catDisplayName || `صنف باركود ${code}`,
            labelSiteName: catDisplayName || "",
            doseForm: (cat && cat.form) || ""
        };
        recordRecentScannedItem(item);

        // If the Label Modal is currently open, route directly into it
        if (currentModalType === "labels") {
            const scanInput = document.getElementById("pfsLabelScanInput");
            if (scanInput) {
                scanInput.value = rawCode;
                scanInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                return;
            }
        }

        if (currentModalType) return;

        showScanBanner(item, siteInfo, labelData, labelSettings);
    }

    // Global passive barcode scanner listener (never blocks Juleb input!)
    function setupPassiveBarcodeListener() {
        let scanBuf = "";
        let lastKeyAt = 0;
        const isBarcodeLike = (txt) => {
            const clean = String(txt || "").trim().replace(/^\][A-Za-z][0-9A-Za-z]/, "");
            return clean.length >= 8 && (/\(01\)|^01\d{14}/.test(clean) || /^\d{8,18}$/.test(normalizeDigits(clean).replace(/\s+/g, "")));
        };

        document.addEventListener("keydown", (e) => {
            if (extSettings.extensionEnabled === false) return;
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const target = e.target;
            if (target && typeof target.closest === "function" && target.closest("#pfs-pos-overlay")) return;

            const now = Date.now();
            if (e.key === "Enter" || e.key === "Tab") {
                const candidate = scanBuf.trim();
                scanBuf = "";
                if (isBarcodeLike(candidate)) {
                    handlePassiveBarcodeOrGtinScan(candidate);
                    return;
                }
                // Also support typing a barcode in Juleb's product search box + Enter
                if (target && target.tagName === "INPUT" && target.type !== "password") {
                    const val = (target.value || "").trim();
                    if (isBarcodeLike(val)) {
                        handlePassiveBarcodeOrGtinScan(val);
                    }
                }
                return;
            }

            if (e.key && e.key.length === 1) {
                if (now - lastKeyAt > 90) {
                    scanBuf = e.key;
                } else {
                    scanBuf += e.key;
                }
                lastKeyAt = now;
            }
        }, true);
    }

    async function openLabelPrinterModal(preScannedCode = "") {
        closeActiveModal();
        currentModalType = "labels";

        const [labelRes, cartItems] = await Promise.all([
            sendBgMessage("GET_LABEL_DATA"),
            extractPosCartProducts()
        ]);

        let latestLabelData = (labelRes && labelRes.data) || { pinnedRecipes: [], customMedicines: [], medicineCatalog: [], printHistory: [], settings: {} };
        let latestLabelSettings = latestLabelData.settings || {};

        // Merge POS cart items + recent passive scans and enrich from label site catalog
        const mergedItems = [...cartItems];
        recentScannedItems.forEach(sc => {
            const scKey = normalizeBarcodeKey(sc.gtin || sc.barcode) || normalizeMedNameKey(sc.name);
            const exists = mergedItems.some(it => (normalizeBarcodeKey(it.gtin || it.barcode) || normalizeMedNameKey(it.name)) === scKey);
            if (!exists) mergedItems.push(sc);
        });
        mergedItems.forEach(it => {
            const info = findLabelSiteInfo(it, latestLabelData);
            if (info.catalogMed) {
                if (!it.doseForm && info.catalogMed.form) it.doseForm = info.catalogMed.form;
                if (!it.labelSiteName) {
                    it.labelSiteName = info.catalogMed.nameAr && info.catalogMed.nameEn && info.catalogMed.nameAr !== info.catalogMed.nameEn
                        ? `${info.catalogMed.nameAr} - ${info.catalogMed.nameEn}`
                        : (info.catalogMed.nameEn || info.catalogMed.nameAr);
                }
            }
        });

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">🏷️ طباعة ملصقات الأدوية (الباركود / GTIN)</h2>
                        <p class="pfs-pos-subtitle">يستدعي معلومات الدواء والوصفات المثبّتة وسجل الجرعات تلقائياً من موقع الوصفات</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${labelRes && labelRes.printerOnline ? "ok" : "err"}">
                        ${labelRes && labelRes.printerOnline ? `🖨️ الطابعة متصلة: ${escapeHtml(labelRes.activePrinter || "جاهزة")}` : "🔴 خادم الطباعة (9123) غير متصل"}
                    </span>
                    <span class="pfs-pos-badge ok" id="pfsPinnedCountBadge">📌 الوصفات المثبتة المتزامنة: ${(latestLabelData.pinnedRecipes || []).length}</span>
                    <button type="button" class="pfs-pos-btn-mini accent" id="pfsFetchLastOrderBtn">🧾 سحب أصناف آخر فاتورة مباعة</button>
                    <button type="button" class="pfs-pos-btn-mini" id="pfsOpenLabelSiteBtn">🌐 موقع الملصقات</button>
                </div>

                <div class="pfs-scan-bar">
                    <input type="text" class="pfs-pos-input" id="pfsLabelScanInput" placeholder="امسح الباركود أو GTIN / GS1 هنا واضغط Enter..." value="${escapeHtml(preScannedCode)}">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsLabelScanBtn">🔍 فحص الكود</button>
                </div>

                <div class="pfs-pos-field-row" style="margin-bottom:10px;">
                    <div class="pfs-pos-field">
                        <label><span>اسم المريض على الملصق (اختياري)</span></label>
                        <input type="text" class="pfs-pos-input" id="pfsLabelPatientInput" placeholder="اتركه فارغاً للطباعة بدون اسم المريض">
                    </div>
                    <div class="pfs-pos-field" style="justify-content:flex-end;">
                        <label class="pfs-warn-chk" style="margin-top:20px;">
                            <input type="checkbox" id="pfsAutoPrintPinnedChk" checked>
                            <span>طباعة تلقائية فورية عند مسح دواء مثبّت بالباركود</span>
                        </label>
                    </div>
                </div>

                <div class="pfs-item-list" id="pfsCartItemsList"></div>
                <div id="pfsDosageContainer"></div>
                <div class="pfs-pos-error-box" id="pfsLabelErrorBox" style="display:none;"></div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsPrintAllPinnedBtn">⚡ طباعة كل الأدوية المثبّتة بالسلة</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsCloseLabelsBtn">إغلاق</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const scanInput = overlay.querySelector("#pfsLabelScanInput");
        const patientInput = overlay.querySelector("#pfsLabelPatientInput");
        const listEl = overlay.querySelector("#pfsCartItemsList");
        const dosageContainer = overlay.querySelector("#pfsDosageContainer");
        const errBox = overlay.querySelector("#pfsLabelErrorBox");
        const autoPrintChk = overlay.querySelector("#pfsAutoPrintPinnedChk");
        const pinnedCountBadge = overlay.querySelector("#pfsPinnedCountBadge");

        let currentItems = [...mergedItems];

        const showErr = (msg) => {
            errBox.textContent = msg;
            errBox.style.display = msg ? "block" : "none";
        };

        const openDosageEditor = (item, existingRecipe = null, siteInfo = null) => {
            const info = siteInfo || findLabelSiteInfo(item, latestLabelData);
            const resolvedRecipe = existingRecipe || info.pinned || info.historyRecipe || null;
            const defForm = (resolvedRecipe && resolvedRecipe.doseForm) || (info.catalogMed && info.catalogMed.form) || item.doseForm || "قرص";
            const defQty = (resolvedRecipe && resolvedRecipe.doseQty) || "1";
            const defFreq = (resolvedRecipe && resolvedRecipe.doseFreq) || "مرتين يومياً";
            const defTiming = (resolvedRecipe && resolvedRecipe.doseTiming !== undefined) ? resolvedRecipe.doseTiming : "بعد الأكل";
            const defDuration = (resolvedRecipe && resolvedRecipe.doseDuration) || "";
            const defExpiry = item.expiry || (resolvedRecipe && resolvedRecipe.expiryDate) || "";
            const defPicto = (resolvedRecipe && resolvedRecipe.pictograms) || { morning: true, noon: false, evening: true, bedtime: false };
            const defWarns = (resolvedRecipe && Array.isArray(resolvedRecipe.warnings)) ? resolvedRecipe.warnings : ["يحفظ بعيداً عن متناول الأطفال"];
            const sourceBadgeHtml = info.pinned
                ? `<div style="font-size:11.5px;color:#6ee7b7;margin-bottom:8px;">📌 مستدعى من الوصفات المثبّتة بموقع الوصفات</div>`
                : info.historyRecipe
                    ? `<div style="font-size:11.5px;color:#38bdf8;margin-bottom:8px;">📜 مستدعى من سجل الوصفات بموقع الوصفات</div>`
                    : info.catalogMed
                        ? `<div style="font-size:11.5px;color:#fcd34d;margin-bottom:8px;">💊 الشكل الدوائي (${escapeHtml(defForm)}) مستدعى من قاعدة بيانات موقع الوصفات</div>`
                        : "";

            dosageContainer.innerHTML = `
                <div class="pfs-dosage-panel">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
                        <strong style="color:#38bdf8;font-size:14px;">💊 اختيار الجرعة: ${escapeHtml(item.labelSiteName || item.name || item.medicineName || "دواء")}</strong>
                        <span style="font-size:11.5px;color:#94a3b8;direction:ltr;">${escapeHtml(item.gtin || item.barcode || "")}</span>
                    </div>
                    ${sourceBadgeHtml}

                    <div class="pfs-pos-field-row">
                        <div class="pfs-pos-field">
                            <label>شكل الجرعة</label>
                            <select class="pfs-select" id="pfsDoseForm">
                                ${DOSE_FORMS.map(o => `<option value="${o.value}" ${o.value === defForm ? "selected" : ""}>${o.label}</option>`).join("")}
                            </select>
                        </div>
                        <div class="pfs-pos-field">
                            <label>كمية الجرعة</label>
                            <select class="pfs-select" id="pfsDoseQty">
                                ${DOSE_QTYS.map(o => `<option value="${o.value}" ${o.value === defQty ? "selected" : ""}>${o.label}</option>`).join("")}
                            </select>
                        </div>
                    </div>

                    <div class="pfs-pos-field-row">
                        <div class="pfs-pos-field">
                            <label>التكرار اليومي</label>
                            <select class="pfs-select" id="pfsDoseFreq">
                                ${DOSE_FREQS.map(f => `<option value="${f}" ${f === defFreq ? "selected" : ""}>${f}</option>`).join("")}
                            </select>
                        </div>
                        <div class="pfs-pos-field">
                            <label>توقيت الأكل</label>
                            <select class="pfs-select" id="pfsDoseTiming">
                                ${DOSE_TIMINGS.map(t => `<option value="${t.value}" ${t.value === defTiming ? "selected" : ""}>${t.label}</option>`).join("")}
                            </select>
                        </div>
                    </div>

                    <div class="pfs-pos-field-row">
                        <div class="pfs-pos-field">
                            <label>المدة بالأيام (اختياري)</label>
                            <input type="number" min="1" max="180" class="pfs-pos-input" id="pfsDoseDuration" value="${escapeHtml(defDuration)}" placeholder="مثال: 7">
                        </div>
                        <div class="pfs-pos-field">
                            <label>تاريخ الانتهاء (YYYY-MM اختياري)</label>
                            <input type="month" class="pfs-pos-input" id="pfsDoseExpiry" value="${escapeHtml(defExpiry)}">
                        </div>
                    </div>

                    <div class="pfs-picto-row">
                        <button type="button" class="pfs-picto-btn ${defPicto.morning ? "active" : ""}" data-time="morning">🌅 الصباح</button>
                        <button type="button" class="pfs-picto-btn ${defPicto.noon ? "active" : ""}" data-time="noon">☀️ الظهر</button>
                        <button type="button" class="pfs-picto-btn ${defPicto.evening ? "active" : ""}" data-time="evening">🌆 المساء</button>
                        <button type="button" class="pfs-picto-btn ${defPicto.bedtime ? "active" : ""}" data-time="bedtime">🌙 قبل النوم</button>
                    </div>

                    <div class="pfs-pos-field" style="margin-bottom:10px;">
                        <label>نص إرشادات الاستخدام المطبوع</label>
                        <input type="text" class="pfs-pos-input" id="pfsDoseInstructions" value="${escapeHtml((resolvedRecipe && resolvedRecipe.instructions) || buildArabicInstructions({ doseForm: defForm, doseQty: defQty, doseFreq: defFreq, doseTiming: defTiming, doseDuration: defDuration }))}">
                    </div>

                    <div class="pfs-warn-grid">
                        ${DEFAULT_WARNINGS.map(w => `
                            <label class="pfs-warn-chk">
                                <input type="checkbox" class="pfs-warn-item" value="${escapeHtml(w)}" ${defWarns.includes(w) ? "checked" : ""}>
                                <span>${escapeHtml(w)}</span>
                            </label>
                        `).join("")}
                    </div>

                    <label class="pfs-warn-chk" style="margin-bottom:12px;color:#6ee7b7;font-weight:700;">
                        <input type="checkbox" id="pfsPinAfterPrintChk" checked>
                        <span>📌 تثبيت هذه الوصفة في سجل الوصفات للطباعة المباشرة مستقبلاً</span>
                    </label>

                    <div class="pfs-pos-actions">
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsSaveAndPrintDoseBtn">🖨️ طباعة الملصق الآن</button>
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsCancelDoseBtn">إلغاء</button>
                    </div>
                </div>
            `;

            const formEl = dosageContainer.querySelector("#pfsDoseForm");
            const qtyEl = dosageContainer.querySelector("#pfsDoseQty");
            const freqEl = dosageContainer.querySelector("#pfsDoseFreq");
            const timingEl = dosageContainer.querySelector("#pfsDoseTiming");
            const durEl = dosageContainer.querySelector("#pfsDoseDuration");
            const expEl = dosageContainer.querySelector("#pfsDoseExpiry");
            const instEl = dosageContainer.querySelector("#pfsDoseInstructions");

            const refreshInstructions = () => {
                instEl.value = buildArabicInstructions({
                    doseForm: formEl.value,
                    doseQty: qtyEl.value,
                    doseFreq: freqEl.value,
                    doseTiming: timingEl.value,
                    doseDuration: durEl.value
                });
            };

            [formEl, qtyEl, freqEl, timingEl, durEl].forEach(el => el.addEventListener("change", refreshInstructions));
            durEl.addEventListener("input", refreshInstructions);

            dosageContainer.querySelectorAll(".pfs-picto-btn").forEach(btn => {
                btn.addEventListener("click", () => btn.classList.toggle("active"));
            });

            dosageContainer.querySelector("#pfsCancelDoseBtn").addEventListener("click", () => {
                dosageContainer.innerHTML = "";
            });

            dosageContainer.querySelector("#pfsSaveAndPrintDoseBtn").addEventListener("click", async () => {
                showErr("");
                const pictograms = { morning: false, noon: false, evening: false, bedtime: false };
                dosageContainer.querySelectorAll(".pfs-picto-btn.active").forEach(b => {
                    pictograms[b.getAttribute("data-time")] = true;
                });
                const warnings = Array.from(dosageContainer.querySelectorAll(".pfs-warn-item:checked")).map(c => c.value);

                const rec = {
                    id: (info.pinned && info.pinned.id) ? info.pinned.id : Date.now(),
                    gtin: item.gtin || item.barcode || "",
                    barcode: item.barcode || item.gtin || "",
                    medicineName: item.labelSiteName || item.name || item.medicineName || "دواء",
                    doseForm: formEl.value,
                    doseQty: qtyEl.value,
                    doseFreq: freqEl.value,
                    doseTiming: timingEl.value,
                    doseDuration: durEl.value,
                    expiryDate: expEl.value || "",
                    instructions: instEl.value.trim(),
                    warnings,
                    pictograms,
                    patientName: patientInput.value.trim()
                };

                const btn = dosageContainer.querySelector("#pfsSaveAndPrintDoseBtn");
                btn.disabled = true;
                btn.textContent = "جاري الطباعة...";

                if (dosageContainer.querySelector("#pfsPinAfterPrintChk").checked) {
                    const pinRes = await sendBgMessage("SAVE_PINNED_RECIPE", rec);
                    if (pinRes && pinRes.ok && pinRes.data) {
                        latestLabelData = { ...latestLabelData, ...pinRes.data };
                        if (pinnedCountBadge) {
                            pinnedCountBadge.textContent = `📌 الوصفات المثبتة المتزامنة: ${(latestLabelData.pinnedRecipes || []).length}`;
                        }
                    }
                }

                const printRes = await printLabelRecords([rec], latestLabelSettings);
                btn.disabled = false;
                btn.textContent = "🖨️ طباعة الملصق الآن";

                if (printRes && printRes.ok) {
                    showToast(`🖨️ تمت طباعة ملصق (${rec.medicineName}) بنجاح`);
                    dosageContainer.innerHTML = "";
                    renderItems();
                } else {
                    showErr(`فشلت الطباعة: ${(printRes && printRes.error) || "تأكد من تشغيل السيرفر الموحّد"}`);
                }
            });
        };

        const renderItems = () => {
            if (currentItems.length === 0) {
                listEl.innerHTML = `<div class="pfs-pos-stat" style="text-align:center;color:#94a3b8;">لا توجد أصناف بالسلة حالياً — امسح الباركود بالأعلى أو اضغط «سحب أصناف آخر فاتورة مباعة».</div>`;
                return;
            }
            listEl.innerHTML = "";
            currentItems.forEach((item) => {
                const siteInfo = findLabelSiteInfo(item, latestLabelData);
                const pinned = siteInfo.pinned;
                const historyRecipe = siteInfo.historyRecipe;
                const catalogMed = siteInfo.catalogMed;
                const row = document.createElement("div");
                row.className = `pfs-item-row ${pinned ? "pinned" : "unpinned"}`;
                const codeLabel = [item.gtin, item.barcode, item.default_code].filter(Boolean)[0] || "بدون باركود";

                let statusLineHtml = `<div class="pfs-item-inst" style="color:#fcd34d;">⚠️ غير مثبّت في سجل الوصفات — يتطلب اختيار الجرعة</div>`;
                if (pinned) {
                    statusLineHtml = `<div class="pfs-item-inst">📌 مثبّت بموقع الوصفات: ${escapeHtml(pinned.instructions || "")}</div>`;
                } else if (historyRecipe) {
                    statusLineHtml = `<div class="pfs-item-inst" style="color:#38bdf8;">📜 آخر جرعة من موقع الوصفات: ${escapeHtml(historyRecipe.instructions || "")}</div>`;
                } else if (catalogMed) {
                    statusLineHtml = `<div class="pfs-item-inst" style="color:#fcd34d;">💊 من قاعدة موقع الوصفات (${escapeHtml(catalogMed.form || "قرص")}) — اختر الجرعة</div>`;
                }

                row.innerHTML = `
                    <div class="pfs-item-meta">
                        <div class="pfs-item-name">${escapeHtml(item.labelSiteName || item.name)}</div>
                        <div class="pfs-item-sub">الباركود/GTIN: ${escapeHtml(codeLabel)} | الكمية: ${escapeHtml(item.qty || 1)}</div>
                        ${statusLineHtml}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${pinned ? `
                            <button type="button" class="pfs-pos-btn-mini active pfs-btn-print-pinned">🖨️ طباعة مباشرة</button>
                            <button type="button" class="pfs-pos-btn-mini pfs-btn-edit-dose">✏️ تعديل الجرعة</button>
                        ` : historyRecipe ? `
                            <button type="button" class="pfs-pos-btn-mini active pfs-btn-print-history">🖨️ طباعة آخر جرعة</button>
                            <button type="button" class="pfs-pos-btn-mini accent pfs-btn-edit-dose">📝 تعديل وتثبيت</button>
                        ` : `
                            <button type="button" class="pfs-pos-btn-mini accent pfs-btn-pick-dose">📝 اختيار الجرعة والطباعة</button>
                        `}
                    </div>
                `;

                const printPinnedBtn = row.querySelector(".pfs-btn-print-pinned");
                if (printPinnedBtn) {
                    printPinnedBtn.addEventListener("click", async () => {
                        showErr("");
                        const res = await printLabelRecords([{
                            ...pinned,
                            medicineName: item.labelSiteName || pinned.medicineName || item.name,
                            gtin: item.gtin || pinned.gtin,
                            barcode: item.barcode || pinned.barcode,
                            expiryDate: item.expiry || pinned.expiryDate,
                            patientName: patientInput.value.trim()
                        }], latestLabelSettings);
                        if (res && res.ok) showToast(`🖨️ تمت طباعة (${item.name}) مباشرة`);
                        else showErr(`فشلت الطباعة: ${(res && res.error) || "خطأ غير معروف"}`);
                    });
                }

                const printHistBtn = row.querySelector(".pfs-btn-print-history");
                if (printHistBtn && historyRecipe) {
                    printHistBtn.addEventListener("click", async () => {
                        showErr("");
                        const res = await printLabelRecords([{
                            ...historyRecipe,
                            medicineName: item.labelSiteName || historyRecipe.medicineName || item.name,
                            gtin: item.gtin || historyRecipe.gtin,
                            barcode: item.barcode || historyRecipe.barcode,
                            expiryDate: item.expiry || historyRecipe.expiryDate,
                            patientName: patientInput.value.trim()
                        }], latestLabelSettings);
                        if (res && res.ok) showToast(`🖨️ تمت طباعة (${item.name}) بآخر جرعة مسجلة`);
                        else showErr(`فشلت الطباعة: ${(res && res.error) || "خطأ غير معروف"}`);
                    });
                }

                const editBtn = row.querySelector(".pfs-btn-edit-dose");
                if (editBtn) editBtn.addEventListener("click", () => openDosageEditor(item, pinned || historyRecipe, siteInfo));

                const pickBtn = row.querySelector(".pfs-btn-pick-dose");
                if (pickBtn) pickBtn.addEventListener("click", () => openDosageEditor(item, null, siteInfo));

                listEl.appendChild(row);
            });
        };

        const handleScanLookup = async (rawCode) => {
            showErr("");
            const parsed = parseGs1OrBarcode(rawCode);
            if (!parsed.gtin && !parsed.raw) return;

            const freshRes = await sendBgMessage("GET_LABEL_DATA");
            if (freshRes && freshRes.ok && freshRes.data) {
                latestLabelData = freshRes.data;
                latestLabelSettings = latestLabelData.settings || {};
                if (pinnedCountBadge) {
                    pinnedCountBadge.textContent = `📌 الوصفات المثبتة المتزامنة: ${(latestLabelData.pinnedRecipes || []).length}`;
                }
            }

            const codeKey = normalizeBarcodeKey(parsed.gtin || parsed.raw);
            let matchedItem = currentItems.find(it =>
                [it.gtin, it.barcode, it.default_code].map(normalizeBarcodeKey).includes(codeKey)
            );

            if (!matchedItem) {
                const odooProd = await lookupOdooProductByCodeOrName({ code: parsed.gtin || parsed.raw, batch: parsed.batch });
                const tempItem = {
                    raw: rawCode,
                    name: (odooProd && odooProd.name) || "",
                    barcode: (odooProd && odooProd.barcode) || parsed.gtin || parsed.raw,
                    gtin: parsed.gtin || (odooProd && odooProd.barcode) || parsed.raw,
                    default_code: (odooProd && odooProd.default_code) || "",
                    expiry: parsed.expiry || "",
                    qty: 1
                };
                const catInfo = findLabelSiteInfo(tempItem, latestLabelData).catalogMed;
                const catName = catInfo
                    ? (catInfo.nameAr && catInfo.nameEn && catInfo.nameAr !== catInfo.nameEn ? `${catInfo.nameAr} - ${catInfo.nameEn}` : (catInfo.nameEn || catInfo.nameAr))
                    : "";
                matchedItem = {
                    ...tempItem,
                    name: tempItem.name || catName || `صنف باركود ${parsed.gtin || parsed.raw}`,
                    labelSiteName: catName || "",
                    doseForm: (catInfo && catInfo.form) || ""
                };
                currentItems.unshift(matchedItem);
                recordRecentScannedItem(matchedItem);
                renderItems();
            } else {
                if (parsed.expiry) matchedItem.expiry = parsed.expiry;
                const catInfo = findLabelSiteInfo(matchedItem, latestLabelData).catalogMed;
                if (catInfo) {
                    if (!matchedItem.doseForm && catInfo.form) matchedItem.doseForm = catInfo.form;
                    if (!matchedItem.labelSiteName) {
                        matchedItem.labelSiteName = catInfo.nameAr && catInfo.nameEn && catInfo.nameAr !== catInfo.nameEn
                            ? `${catInfo.nameAr} - ${catInfo.nameEn}`
                            : (catInfo.nameEn || catInfo.nameAr);
                    }
                }
            }

            const siteInfo = findLabelSiteInfo(matchedItem, latestLabelData);
            if (siteInfo.pinned) {
                if (autoPrintChk.checked) {
                    const res = await printLabelRecords([{
                        ...siteInfo.pinned,
                        medicineName: matchedItem.labelSiteName || siteInfo.pinned.medicineName || matchedItem.name,
                        gtin: matchedItem.gtin || siteInfo.pinned.gtin,
                        barcode: matchedItem.barcode || siteInfo.pinned.barcode,
                        expiryDate: matchedItem.expiry || siteInfo.pinned.expiryDate,
                        patientName: patientInput.value.trim()
                    }], latestLabelSettings);
                    if (res && res.ok) {
                        showToast(`⚡ تمت طباعة (${matchedItem.name}) مباشرة`);
                        scanInput.value = "";
                    } else {
                        showErr(`فشلت الطباعة المباشرة: ${(res && res.error) || ""}`);
                    }
                } else {
                    openDosageEditor(matchedItem, siteInfo.pinned, siteInfo);
                }
            } else if (siteInfo.historyRecipe) {
                openDosageEditor(matchedItem, siteInfo.historyRecipe, siteInfo);
            } else {
                openDosageEditor(matchedItem, null, siteInfo);
            }
        };

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsCloseLabelsBtn").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsOpenLabelSiteBtn").addEventListener("click", () => {
            window.open(labelRes.labelAppUrl || "https://label.ahesolu.com", "_blank");
        });

        overlay.querySelector("#pfsFetchLastOrderBtn").addEventListener("click", async () => {
            showErr("");
            const btn = overlay.querySelector("#pfsFetchLastOrderBtn");
            btn.disabled = true;
            btn.textContent = "جاري السحب...";
            try {
                const items = await fetchLastSoldOrderItems();
                if (items.length === 0) {
                    showErr("لم يتم العثور على أصناف في آخر فاتورة مباعة.");
                } else {
                    items.forEach(it => {
                        const info = findLabelSiteInfo(it, latestLabelData);
                        if (info.catalogMed) {
                            if (!it.doseForm && info.catalogMed.form) it.doseForm = info.catalogMed.form;
                            if (!it.labelSiteName) {
                                it.labelSiteName = info.catalogMed.nameAr && info.catalogMed.nameEn && info.catalogMed.nameAr !== info.catalogMed.nameEn
                                    ? `${info.catalogMed.nameAr} - ${info.catalogMed.nameEn}`
                                    : (info.catalogMed.nameEn || info.catalogMed.nameAr);
                            }
                        }
                    });
                    currentItems = items;
                    renderItems();
                    showToast(`🧾 تم سحب ${items.length} صنف من آخر فاتورة مباعة`);
                }
            } catch (err) {
                showErr(`تعذّر سحب آخر فاتورة: ${err.message}`);
            } finally {
                btn.disabled = false;
                btn.textContent = "🧾 سحب أصناف آخر فاتورة مباعة";
            }
        });

        overlay.querySelector("#pfsLabelScanBtn").addEventListener("click", () => handleScanLookup(scanInput.value));
        scanInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                handleScanLookup(scanInput.value);
            }
        });

        overlay.querySelector("#pfsPrintAllPinnedBtn").addEventListener("click", async () => {
            showErr("");
            const pinnedRecords = [];
            currentItems.forEach(item => {
                const pinned = findLabelSiteInfo(item, latestLabelData).pinned;
                if (pinned) {
                    pinnedRecords.push({
                        ...pinned,
                        medicineName: item.labelSiteName || pinned.medicineName || item.name,
                        gtin: item.gtin || pinned.gtin,
                        barcode: item.barcode || pinned.barcode,
                        expiryDate: item.expiry || pinned.expiryDate,
                        patientName: patientInput.value.trim()
                    });
                }
            });
            if (pinnedRecords.length === 0) {
                showErr("لا توجد أصناف مثبّتة في القائمة الحالية. اختر الجرعة للأصناف غير المثبّتة أولاً.");
                return;
            }
            const res = await printLabelRecords(pinnedRecords, latestLabelSettings);
            if (res && res.ok) {
                showToast(`⚡ تمت طباعة (${pinnedRecords.length}) ملصق بنجاح`);
            } else {
                showErr(`فشلت الطباعة المجمعة: ${(res && res.error) || ""}`);
            }
        });

        renderItems();
        setTimeout(() => scanInput.focus(), 100);
        if (preScannedCode) handleScanLookup(preScannedCode);
    }

    // -------------------------------------------------------------
    // EXCEL / CSV HELPERS & JULEB PRODUCT EXTRACTOR (FIXED STOCK)
    // -------------------------------------------------------------
    function xmlEscape(val) {
        return String(val === null || val === undefined ? "" : val)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&apos;");
    }

    function downloadExcelSpreadsheetXml(sheets, filename) {
        const sheetsXml = sheets.map(sheet => {
            const xmlRows = [];
            xmlRows.push(`<Row>${sheet.headers.map(h => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEscape(h)}</Data></Cell>`).join("")}</Row>`);
            sheet.rows.forEach(rowCells => {
                xmlRows.push(`<Row>${rowCells.map(c => {
                    const styleAttr = c.styleId ? ` ss:StyleID="${c.styleId}"` : "";
                    return `<Cell${styleAttr}><Data ss:Type="${c.type}">${xmlEscape(c.val)}</Data></Cell>`;
                }).join("")}</Row>`);
            });
            return `<Worksheet ss:Name="${xmlEscape(sheet.name)}" ss:RightToLeft="1"><Table>${xmlRows.join("")}</Table></Worksheet>`;
        }).join("\n");

        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hdr">
   <Font ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#059669" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="txt">
   <NumberFormat ss:Format="@"/>
  </Style>
 </Styles>
 ${sheetsXml}
</Workbook>`;

        const blob = new Blob([xml], { type: "application/vnd.ms-excel;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    function downloadCsvFile(headers, rows, filename) {
        const csvEsc = (v) => `"${String(v === null || v === undefined ? "" : v).replace(/"/g, '""')}"`;
        const lines = [headers.map(csvEsc).join(",")];
        rows.forEach(row => lines.push(row.map(csvEsc).join(",")));
        const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    function scrapeVisiblePosScreenProducts() {
        const cards = document.querySelectorAll(".product, .product-card, article.product");
        const rows = [];
        cards.forEach(card => {
            const nameEl = card.querySelector(".product-name, .product-title, .name");
            const priceEl = card.querySelector(".price-tag, .product-price, .price");
            const name = nameEl ? (nameEl.innerText || "").trim() : (card.innerText || "").trim().split("\n")[0];
            if (!name) return;
            const price = priceEl ? parseNumericValue(priceEl.innerText) : "";
            rows.push({
                name,
                default_code: card.getAttribute("data-product-id") || "",
                barcode: "",
                gtin: "",
                qty: "",
                salePrice: price !== null ? price : "",
                costPrice: ""
            });
        });
        return rows;
    }

    function roundQty(val) {
        const n = Number(val) || 0;
        return Math.round(n * 1000) / 1000;
    }

    async function fetchBranchStockQuantMap(locationId) {
        if (!locationId) return { map: null, source: "none", error: "لم يُحدَّد موقع المخزن" };
        const domain = [
            ["location_id", "child_of", locationId],
            ["location_id.usage", "=", "internal"]
        ];
        try {
            // Only stored fields (quantity, reserved_quantity) — never non-stored available_quantity
            const groups = await odooCallKw("stock.quant", "read_group", [
                domain,
                ["product_id", "quantity", "reserved_quantity"],
                ["product_id"]
            ], { lazy: false });
            if (Array.isArray(groups)) {
                const map = new Map();
                groups.forEach(g => {
                    const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                    if (!pid) return;
                    const onHand = roundQty(g.quantity);
                    const reserved = roundQty(g.reserved_quantity);
                    map.set(pid, {
                        onHand,
                        reserved,
                        available: roundQty(onHand - reserved)
                    });
                });
                return { map, source: "stock.quant.read_group", error: null };
            }
        } catch (_) {}

        try {
            const map = new Map();
            let offset = 0;
            const limit = 2000;
            while (true) {
                const rows = await odooCallKw("stock.quant", "search_read", [domain], {
                    fields: ["product_id", "quantity", "reserved_quantity"],
                    offset,
                    limit,
                    order: "id asc"
                });
                if (!Array.isArray(rows) || rows.length === 0) break;
                rows.forEach(r => {
                    const pid = Array.isArray(r.product_id) ? r.product_id[0] : null;
                    if (!pid) return;
                    const prev = map.get(pid) || { onHand: 0, reserved: 0, available: 0 };
                    const onHand = roundQty(prev.onHand + (Number(r.quantity) || 0));
                    const reserved = roundQty(prev.reserved + (Number(r.reserved_quantity) || 0));
                    map.set(pid, { onHand, reserved, available: roundQty(onHand - reserved) });
                });
                offset += rows.length;
                if (rows.length < limit) break;
            }
            return { map, source: "stock.quant.search_read", error: null };
        } catch (err) {
            return { map: null, source: "product.qty_available_fallback", error: err && err.message ? err.message : "تعذّر الوصول لجدول stock.quant" };
        }
    }

    function sanitizeBarcodeOrGtin(raw) {
        if (raw === null || raw === undefined || typeof raw === "boolean" || typeof raw === "object") return "";
        let s = normalizeDigits(String(raw)).trim();
        if (!s || /^(false|true|null|undefined|nan)$/i.test(s)) return "";
        if (/[\u0600-\u06FF]/.test(s) && !/\d{6,}/.test(s)) return "";
        if (/^01\d{14}|\(01\)|^\][A-Za-z]/.test(s)) {
            const parsed = parseGs1OrBarcode(s);
            if (parsed && parsed.gtin) s = parsed.gtin;
        }
        return s.trim();
    }

    function isDigitsBarcode(code, minLen = 8, maxLen = 14) {
        return new RegExp(`^\\d{${minLen},${maxLen}}$`).test(String(code || ""));
    }

    async function fetchExtraBarcodesForProducts(productIds, tmplToProdMap, meta) {
        const extraMap = new Map();
        const addCode = (pid, rawCode) => {
            const clean = sanitizeBarcodeOrGtin(rawCode);
            if (!clean || !pid) return;
            if (!extraMap.has(pid)) extraMap.set(pid, []);
            const arr = extraMap.get(pid);
            if (!arr.includes(clean)) arr.push(clean);
        };

        if (productIds.length > 0) {
            try {
                const packRows = await odooCallKw("product.packaging", "search_read", [
                    [["product_id", "in", productIds], ["barcode", "!=", false]]
                ], { fields: ["product_id", "barcode", "qty"], limit: 5000 });
                if (Array.isArray(packRows)) {
                    packRows.forEach(pk => {
                        const pid = Array.isArray(pk.product_id) ? pk.product_id[0] : pk.product_id;
                        addCode(pid, pk.barcode);
                    });
                }
            } catch (_) {}
        }

        const relDefs = (meta && Array.isArray(meta.barcodeRelationFields)) ? meta.barcodeRelationFields : [];
        for (const rel of relDefs.slice(0, 3)) {
            try {
                const relFields = await odooCallKw(rel.relation, "fields_get", [], { attributes: ["type"] });
                const rKeys = Object.keys(relFields || {});
                const codeField = rKeys.find(k => relFields[k] && relFields[k].type === "char" && /gtin|barcode/i.test(k))
                    || rKeys.find(k => relFields[k] && relFields[k].type === "char" && /^(name|code)$/i.test(k));
                if (!codeField) continue;

                if (rKeys.includes("product_id")) {
                    const rows = await odooCallKw(rel.relation, "search_read", [
                        [["product_id", "in", productIds], [codeField, "!=", false]]
                    ], { fields: ["product_id", codeField], limit: 5000 });
                    if (Array.isArray(rows)) {
                        rows.forEach(r => {
                            const pid = Array.isArray(r.product_id) ? r.product_id[0] : r.product_id;
                            addCode(pid, r[codeField]);
                        });
                    }
                } else if (rKeys.includes("product_tmpl_id") && tmplToProdMap.size > 0) {
                    const tmplIds = Array.from(tmplToProdMap.keys());
                    const rows = await odooCallKw(rel.relation, "search_read", [
                        [["product_tmpl_id", "in", tmplIds], [codeField, "!=", false]]
                    ], { fields: ["product_tmpl_id", codeField], limit: 5000 });
                    if (Array.isArray(rows)) {
                        rows.forEach(r => {
                            const tid = Array.isArray(r.product_tmpl_id) ? r.product_tmpl_id[0] : r.product_tmpl_id;
                            const pids = tmplToProdMap.get(tid) || [];
                            pids.forEach(pid => addCode(pid, r[codeField]));
                        });
                    }
                }
            } catch (_) {}
        }

        return extraMap;
    }

    function resolveProductBarcodeAndGtin(product, extraCodes, meta) {
        const primaryCode = sanitizeBarcodeOrGtin(product.barcode);
        const primaryGtinCandidates = (meta.gtinPrimaryFields || [])
            .map(gf => sanitizeBarcodeOrGtin(product[gf]))
            .filter(Boolean);
        const secondaryGtinCandidates = (meta.gtinSecondaryFields || [])
            .map(gf => sanitizeBarcodeOrGtin(product[gf]))
            .filter(Boolean);

        const allExtras = Array.isArray(extraCodes) ? extraCodes : [];
        const allPool = [];
        [primaryCode, ...primaryGtinCandidates, ...allExtras, ...secondaryGtinCandidates].forEach(c => {
            if (c && !allPool.includes(c)) allPool.push(c);
        });

        const barcode = primaryCode || allExtras[0] || primaryGtinCandidates[0] || secondaryGtinCandidates[0] || "";

        let gtin = "";
        if (primaryGtinCandidates.length > 0) {
            gtin = primaryGtinCandidates[0];
        } else {
            gtin = allPool.find(c => isDigitsBarcode(c, 14, 14))
                || (isDigitsBarcode(primaryCode, 8, 14) ? primaryCode : "")
                || allPool.find(c => isDigitsBarcode(c, 8, 14))
                || secondaryGtinCandidates[0]
                || "";
        }

        const extraBarcodes = allPool
            .filter(c => c !== barcode && c !== gtin)
            .join(" | ");

        return { barcode, gtin, extraBarcodes };
    }

    const NON_REAL_PRODUCT_CODES = new Set([
        "TIPS", "TIP", "DISC", "DISCOUNT", "ICN", "GIFT", "COUPON", "LOYALTY",
        "ROUND", "ROUNDING", "DELIVERY", "SHIPPING", "DEPOSIT", "DOWNPAYMENT",
        "EXPENSE", "FEE", "TAX", "ADJ", "UNKNOWN", "CREDIT_NOTE", "SERVICE"
    ]);
    const NON_REAL_PRODUCT_NAME_RE = /^(tips?|discount|loyalty\s*benefit|gift[\s-]*coupon|unknown\s*product|invoice\s*credit\s*note|credit\s*note|down\s*payment|cash\s*rounding|rounding|delivery(\s*charges?)?|shipping|service\s*charge|pos\s*discount|global\s*discount|خصم|خصومات|إكرامية|كوبون|قسيمة(\s*هدايا)?|نقاط\s*الولاء|إشعار\s*دائن|دفعة\s*مقدمة|تقريب\s*نقدي|منتج\s*غير\s*معروف|رسوم\s*توصيل)$/i;

    function isRealInventoryProduct(p, options = {}) {
        if (!p || typeof p !== "object") return false;
        const pType = String(p.type || "").trim().toLowerCase();
        const pDetailed = String(p.detailed_type || "").trim().toLowerCase();
        if (pType === "service" || pDetailed === "service") return false;
        if (p.is_storable === false) return false;

        const code = p.default_code && typeof p.default_code === "string" ? p.default_code.trim() : "";
        const upperCode = code.toUpperCase();
        if (upperCode && NON_REAL_PRODUCT_CODES.has(upperCode)) return false;

        const rawName = String(p.name || "").trim();
        if (rawName && NON_REAL_PRODUCT_NAME_RE.test(rawName)) return false;

        if (options.requireCode && !code) return false;

        const bc = sanitizeBarcodeOrGtin(options.resolvedBarcode || p.barcode || "");
        const gt = sanitizeBarcodeOrGtin(options.resolvedGtin || "");
        if (!code && !bc && !gt) return false;

        return true;
    }

    async function openProductExportModal() {
        closeActiveModal();
        currentModalType = "export";

        const branch = await resolvePosBranchContext(true);
        let extractedRows = [];
        let cancelRequested = false;

        const warehouses = Array.isArray(branch.warehouses) ? branch.warehouses : [];
        const whOptionsHtml = [
            ...warehouses.map(w => {
                const isDefault = (branch.warehouseId && w.id === branch.warehouseId) || (!branch.warehouseId && warehouses[0] && w.id === warehouses[0].id);
                const locLabel = w.locationName ? ` — ${w.locationName}` : "";
                return `<option value="${w.id}" data-loc="${w.locationId || ""}" ${isDefault ? "selected" : ""}>${escapeHtml(w.name)}${escapeHtml(locLabel)}</option>`;
            }),
            `<option value="company" data-loc="">إجمالي مخزون الشركة (كل الفروع)</option>`
        ].join("");

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">📊 استخراج منتجات جوليب وتصديرها إلى Excel</h2>
                        <p class="pfs-pos-subtitle">يسحب الاسم، رقم الصنف، الباركود، GTIN، الباركودات الإضافية، الكمية الدقيقة بالفرع، سعر البيع، وسعر الشراء</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ok">🏥 نقطة البيع: ${escapeHtml(branch.configName || branch.warehouseName || "الحالية")}</span>
                    ${branch.locationId ? `<span class="pfs-pos-badge">الموقع الافتراضي: ${escapeHtml(branch.locationName || `#${branch.locationId}`)}</span>` : ""}
                </div>

                <div class="pfs-pos-baseline-box" style="flex-wrap:wrap;gap:10px;">
                    <span style="color:#94a3b8;font-weight:700;">نطاق المنتجات:</span>
                    <label><input type="radio" name="pfsExportScope" value="pos" checked> منتجات نقطة البيع</label>
                    <label><input type="radio" name="pfsExportScope" value="in_stock"> المتوفرة بالرصيد (&gt; 0)</label>
                    <label><input type="radio" name="pfsExportScope" value="all"> جميع المنتجات</label>
                    <label><input type="radio" name="pfsExportScope" value="dom"> المعروضة بالشاشة</label>
                    <label style="margin-inline-start:auto;color:#6ee7b7;font-weight:700;"><input type="checkbox" id="pfsExportExcludeNonReal" checked> استبعاد أصناف النظام والخدمات وبدون رقم صنف</label>
                </div>

                <div class="pfs-pos-field-row" style="margin-bottom:10px;">
                    <div class="pfs-pos-field">
                        <label>المخزن / الفرع لاحتساب الكمية</label>
                        <select class="pfs-select" id="pfsExportWarehouseSelect">
                            ${whOptionsHtml}
                        </select>
                    </div>
                    <div class="pfs-pos-field">
                        <label>نوع الرصيد المستخرج</label>
                        <select class="pfs-select" id="pfsExportQtyModeSelect">
                            <option value="onHand" selected>الرصيد الفعلي بالمخزن (On Hand)</option>
                            <option value="available">المتاح للبيع (بعد خصم المحجوز)</option>
                        </select>
                    </div>
                </div>

                <div class="pfs-pos-actions" style="margin-bottom:10px;">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsStartExtractBtn">🚀 بدء سحب المنتجات من جوليب</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-warn" id="pfsCancelExtractBtn" style="display:none;">إيقاف السحب</button>
                </div>

                <div id="pfsExportStatusTxt" style="font-size:12.5px;color:#cbd5e1;margin-bottom:6px;">اختر النطاق والمخزن واضغط بدء السحب.</div>
                <div class="pfs-progress-wrap"><div class="pfs-progress-bar" id="pfsExportProgressBar"></div></div>
                <div class="pfs-pos-error-box" id="pfsExportWarnBox" style="display:none;"></div>

                <div class="pfs-table-preview" id="pfsExportPreviewWrap" style="display:none;">
                    <table>
                        <thead>
                            <tr>
                                <th>م</th><th>اسم الصنف</th><th>رقم الصنف</th><th>الباركود</th><th>GTIN</th><th>باركودات إضافية</th><th>الكمية</th><th>سعر البيع</th><th>سعر الشراء</th>
                            </tr>
                        </thead>
                        <tbody id="pfsExportPreviewBody"></tbody>
                    </table>
                </div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsDownloadXlsBtn" disabled>📥 تحميل ملف Excel (.xls)</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsDownloadCsvBtn" disabled>📄 تحميل CSV</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsCloseExportBtn">إغلاق</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const statusTxt = overlay.querySelector("#pfsExportStatusTxt");
        const progressBar = overlay.querySelector("#pfsExportProgressBar");
        const warnBox = overlay.querySelector("#pfsExportWarnBox");
        const previewWrap = overlay.querySelector("#pfsExportPreviewWrap");
        const previewBody = overlay.querySelector("#pfsExportPreviewBody");
        const startBtn = overlay.querySelector("#pfsStartExtractBtn");
        const cancelBtn = overlay.querySelector("#pfsCancelExtractBtn");
        const xlsBtn = overlay.querySelector("#pfsDownloadXlsBtn");
        const csvBtn = overlay.querySelector("#pfsDownloadCsvBtn");
        const whSelect = overlay.querySelector("#pfsExportWarehouseSelect");
        const qtyModeSelect = overlay.querySelector("#pfsExportQtyModeSelect");
        const excludeNonRealChk = overlay.querySelector("#pfsExportExcludeNonReal");

        const renderPreview = (rows) => {
            if (!rows.length) {
                previewWrap.style.display = "none";
                xlsBtn.disabled = true;
                csvBtn.disabled = true;
                return;
            }
            previewWrap.style.display = "block";
            xlsBtn.disabled = false;
            csvBtn.disabled = false;
            previewBody.innerHTML = rows.slice(0, 60).map((r, i) => `
                <tr>
                    <td>${i + 1}</td>
                    <td>${escapeHtml(r.name)}</td>
                    <td>${escapeHtml(r.default_code || "-")}</td>
                    <td style="direction:ltr;text-align:right;">${escapeHtml(r.barcode || "-")}</td>
                    <td style="direction:ltr;text-align:right;">${escapeHtml(r.gtin || "-")}</td>
                    <td style="direction:ltr;text-align:right;">${escapeHtml(r.extraBarcodes || "-")}</td>
                    <td>${r.qty !== "" && r.qty !== null ? r.qty : "-"}</td>
                    <td>${r.salePrice !== "" && r.salePrice !== null ? r.salePrice : "-"}</td>
                    <td>${r.costPrice !== "" && r.costPrice !== null ? r.costPrice : "غير متاح"}</td>
                </tr>
            `).join("");
        };

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", () => {
            cancelRequested = true;
            closeActiveModal();
        });
        overlay.querySelector("#pfsCloseExportBtn").addEventListener("click", () => {
            cancelRequested = true;
            closeActiveModal();
        });
        cancelBtn.addEventListener("click", () => {
            cancelRequested = true;
        });

        startBtn.addEventListener("click", async () => {
            cancelRequested = false;
            extractedRows = [];
            warnBox.style.display = "none";
            warnBox.textContent = "";
            progressBar.style.width = "0%";
            renderPreview([]);

            const scopeEl = overlay.querySelector("input[name='pfsExportScope']:checked");
            const scope = scopeEl ? scopeEl.value : "pos";
            const selectedWhVal = whSelect ? whSelect.value : "company";
            const selectedOpt = whSelect && whSelect.selectedOptions ? whSelect.selectedOptions[0] : null;
            const selectedLocId = selectedOpt && selectedOpt.getAttribute("data-loc") ? Number(selectedOpt.getAttribute("data-loc")) : null;
            const selectedWhId = selectedWhVal && selectedWhVal !== "company" ? Number(selectedWhVal) : null;
            const qtyMode = qtyModeSelect ? qtyModeSelect.value : "onHand";
            const excludeNonReal = excludeNonRealChk ? Boolean(excludeNonRealChk.checked) : true;

            if (scope === "dom") {
                const rawDomRows = scrapeVisiblePosScreenProducts();
                extractedRows = excludeNonReal
                    ? rawDomRows.filter(r => isRealInventoryProduct(r, { requireCode: false, resolvedBarcode: r.barcode, resolvedGtin: r.gtin }))
                    : rawDomRows;
                progressBar.style.width = "100%";
                statusTxt.textContent = `تم سحب ${extractedRows.length} صنف ظاهر على الشاشة.`;
                renderPreview(extractedRows);
                return;
            }

            startBtn.disabled = true;
            cancelBtn.style.display = "inline-flex";
            statusTxt.textContent = "جاري فحص حقول المنتجات والباركود ومخزون الفرع...";

            try {
                const meta = await discoverProductFields();
                const useBranchLocation = selectedWhVal !== "company" && Boolean(selectedLocId || branch.locationId);
                const effectiveLocId = selectedLocId || branch.locationId;
                const effectiveWhId = selectedWhId || branch.warehouseId;

                let quantResult = { map: null, source: "company", error: null };
                if (useBranchLocation && effectiveLocId) {
                    statusTxt.textContent = "جاري سحب أرصدة المخزون الدقيقة لهذا الفرع من stock.quant...";
                    quantResult = await fetchBranchStockQuantMap(effectiveLocId);
                }

                const quantMap = quantResult.map;
                const rpcContext = { compute_child: true };
                if (useBranchLocation) {
                    if (effectiveWhId) rpcContext.warehouse = effectiveWhId;
                    if (effectiveLocId) rpcContext.location = effectiveLocId;
                }

                const warnNotes = [];
                if (useBranchLocation && !quantMap) {
                    warnNotes.push(`تنبيه المخزون: تعذّر قراءة جدول stock.quant (${quantResult.error || "صلاحيات"}) — تم استخدام رصيد Odoo السياقي (qty_available) للموقع.`);
                }

                let costAllowed = true;
                const baseFields = ["id", "name", "default_code", "barcode", "lst_price", "qty_available", "product_tmpl_id", "type", "detailed_type", "is_storable", ...meta.costFields, ...meta.gtinFields];
                let fields = baseFields.filter((f, idx, arr) => meta.allKeys.has(f) && arr.indexOf(f) === idx);

                let domain = [];
                if (scope === "pos" && meta.allKeys.has("available_in_pos")) {
                    domain.push(["available_in_pos", "=", true]);
                } else if (scope === "in_stock" && !quantMap && meta.allKeys.has("qty_available")) {
                    domain.push(["qty_available", ">", 0]);
                }
                if (excludeNonReal) {
                    if (meta.allKeys.has("detailed_type")) domain.push(["detailed_type", "!=", "service"]);
                    else if (meta.allKeys.has("type")) domain.push(["type", "!=", "service"]);
                }

                const readBatchProducts = async (batchDomain, offsetVal, limitVal) => {
                    try {
                        return await odooCallKw("product.product", "search_read", [batchDomain], {
                            fields,
                            offset: offsetVal,
                            limit: limitVal,
                            order: "id asc",
                            context: rpcContext
                        });
                    } catch (err) {
                        if (costAllowed && /access|denied|standard_price|صلاحية/i.test(err.message || "")) {
                            costAllowed = false;
                            fields = fields.filter(f => !meta.costFields.includes(f));
                            warnNotes.push("ملاحظة: حسابك في جوليب لا يملك صلاحية عرض سعر الشراء (standard_price)، تم التصدير بدون سعر الشراء.");
                            return await odooCallKw("product.product", "search_read", [batchDomain], {
                                fields,
                                offset: offsetVal,
                                limit: limitVal,
                                order: "id asc",
                                context: rpcContext
                            });
                        }
                        throw err;
                    }
                };

                const batchSize = 400;
                let scannedCount = 0;
                let excludedNonRealCount = 0;

                if (scope === "in_stock" && quantMap) {
                    const inStockIds = [];
                    quantMap.forEach((qObj, pid) => {
                        const qv = qtyMode === "available" ? qObj.available : qObj.onHand;
                        if (qv > 0) inStockIds.push(pid);
                    });
                    const totalInStock = inStockIds.length;
                    for (let idx = 0; idx < totalInStock && !cancelRequested; idx += batchSize) {
                        const idChunk = inStockIds.slice(idx, idx + batchSize);
                        const batch = await readBatchProducts([["id", "in", idChunk]], 0, idChunk.length);
                        if (!Array.isArray(batch) || batch.length === 0) continue;

                        const tmplToProd = new Map();
                        batch.forEach(p => {
                            const tid = Array.isArray(p.product_tmpl_id) ? p.product_tmpl_id[0] : p.product_tmpl_id;
                            if (tid) {
                                if (!tmplToProd.has(tid)) tmplToProd.set(tid, []);
                                tmplToProd.get(tid).push(p.id);
                            }
                        });
                        const extraBarcodeMap = await fetchExtraBarcodesForProducts(batch.map(p => p.id), tmplToProd, meta);

                        batch.forEach(p => {
                            const qObj = quantMap.get(p.id) || { onHand: 0, available: 0 };
                            const exactQty = qtyMode === "available" ? qObj.available : qObj.onHand;
                            if (exactQty <= 0) return;

                            const codes = resolveProductBarcodeAndGtin(p, extraBarcodeMap.get(p.id) || [], meta);
                            if (excludeNonReal && !isRealInventoryProduct(p, { requireCode: true, resolvedBarcode: codes.barcode, resolvedGtin: codes.gtin })) {
                                excludedNonRealCount++;
                                return;
                            }
                            let costVal = "";
                            if (costAllowed) {
                                for (const cf of meta.costFields) {
                                    if (p[cf] !== undefined && p[cf] !== null && p[cf] !== false) {
                                        costVal = Number(p[cf]);
                                        break;
                                    }
                                }
                            }
                            extractedRows.push({
                                name: p.name || "",
                                default_code: p.default_code && typeof p.default_code === "string" ? p.default_code : "",
                                barcode: codes.barcode,
                                gtin: codes.gtin,
                                extraBarcodes: codes.extraBarcodes,
                                qty: exactQty,
                                salePrice: p.lst_price !== undefined ? Number(p.lst_price) : "",
                                costPrice: costVal
                            });
                        });

                        scannedCount += batch.length;
                        const pct = totalInStock > 0 ? Math.min(100, Math.round((scannedCount / totalInStock) * 100)) : 100;
                        progressBar.style.width = `${pct}%`;
                        statusTxt.textContent = `تم سحب ${extractedRows.length} صنف متوفر بالمخزون (${scannedCount} / ${totalInStock})...`;
                    }
                } else {
                    let totalCount = 0;
                    try {
                        totalCount = await odooCallKw("product.product", "search_count", [domain], { context: rpcContext });
                    } catch (_) {}

                    let offset = 0;
                    while (!cancelRequested) {
                        const batch = await readBatchProducts(domain, offset, batchSize);
                        if (!Array.isArray(batch) || batch.length === 0) break;

                        const tmplToProd = new Map();
                        batch.forEach(p => {
                            const tid = Array.isArray(p.product_tmpl_id) ? p.product_tmpl_id[0] : p.product_tmpl_id;
                            if (tid) {
                                if (!tmplToProd.has(tid)) tmplToProd.set(tid, []);
                                tmplToProd.get(tid).push(p.id);
                            }
                        });
                        const extraBarcodeMap = await fetchExtraBarcodesForProducts(batch.map(p => p.id), tmplToProd, meta);

                        batch.forEach(p => {
                            const codes = resolveProductBarcodeAndGtin(p, extraBarcodeMap.get(p.id) || [], meta);
                            if (excludeNonReal && !isRealInventoryProduct(p, { requireCode: true, resolvedBarcode: codes.barcode, resolvedGtin: codes.gtin })) {
                                excludedNonRealCount++;
                                return;
                            }
                            let costVal = "";
                            if (costAllowed) {
                                for (const cf of meta.costFields) {
                                    if (p[cf] !== undefined && p[cf] !== null && p[cf] !== false) {
                                        costVal = Number(p[cf]);
                                        break;
                                    }
                                }
                            }

                            let exactQty = "";
                            if (quantMap) {
                                const qObj = quantMap.get(p.id);
                                exactQty = qObj ? (qtyMode === "available" ? qObj.available : qObj.onHand) : 0;
                            } else if (p.qty_available !== undefined) {
                                exactQty = roundQty(p.qty_available);
                            }

                            if (scope === "in_stock" && (Number(exactQty) || 0) <= 0) return;

                            extractedRows.push({
                                name: p.name || "",
                                default_code: p.default_code && typeof p.default_code === "string" ? p.default_code : "",
                                barcode: codes.barcode,
                                gtin: codes.gtin,
                                extraBarcodes: codes.extraBarcodes,
                                qty: exactQty,
                                salePrice: p.lst_price !== undefined ? Number(p.lst_price) : "",
                                costPrice: costVal
                            });
                        });

                        offset += batch.length;
                        const pct = totalCount > 0 ? Math.min(100, Math.round((offset / totalCount) * 100)) : 100;
                        progressBar.style.width = `${pct}%`;
                        statusTxt.textContent = `تم سحب ${extractedRows.length} صنف${totalCount > 0 ? ` (فحص ${Math.min(offset, totalCount)} / ${totalCount})` : ""}...`;

                        if (batch.length < batchSize) break;
                    }
                }

                if (warnNotes.length > 0) {
                    warnBox.textContent = warnNotes.join(" | ");
                    warnBox.style.display = "block";
                }

                const withBarcodeCount = extractedRows.filter(r => r.barcode).length;
                const withGtinCount = extractedRows.filter(r => r.gtin).length;
                const stockLabel = quantMap ? `مخزون الفرع الدقيق (${quantResult.source})` : (useBranchLocation ? "رصيد الموقع السياقي" : "إجمالي مخزون الشركة");

                progressBar.style.width = "100%";
                const exclNote = excludedNonRealCount > 0 ? ` | مستبعد (غير فعلي): ${excludedNonRealCount}` : "";
                statusTxt.textContent = cancelRequested
                    ? `تم إيقاف السحب — تم جمع ${extractedRows.length} صنف${exclNote}.`
                    : `✅ اكتمل السحب: ${extractedRows.length} صنف (${stockLabel}) | بباركود: ${withBarcodeCount} | بـ GTIN: ${withGtinCount}${exclNote}`;
                renderPreview(extractedRows);
            } catch (err) {
                warnBox.textContent = `تعذّر سحب المنتجات: ${err.message}. تأكد أنك مسجّل دخول في جوليب.`;
                warnBox.style.display = "block";
                statusTxt.textContent = "حدث خطأ أثناء السحب.";
            } finally {
                startBtn.disabled = false;
                cancelBtn.style.display = "none";
            }
        });

        xlsBtn.addEventListener("click", () => {
            if (!extractedRows.length) return;
            const headers = ["م", "اسم الصنف", "رقم الصنف", "الباركود", "GTIN", "باركودات إضافية", "الكمية المتاحة", "سعر البيع", "سعر الشراء"];
            const sheetRows = extractedRows.map((r, idx) => [
                { type: "Number", val: idx + 1 },
                { type: "String", val: r.name || "" },
                { type: "String", val: r.default_code || "", styleId: "txt" },
                { type: "String", val: r.barcode || "", styleId: "txt" },
                { type: "String", val: r.gtin || "", styleId: "txt" },
                { type: "String", val: r.extraBarcodes || "", styleId: "txt" },
                { type: r.qty !== "" && r.qty !== null ? "Number" : "String", val: r.qty ?? "" },
                { type: r.salePrice !== "" && r.salePrice !== null ? "Number" : "String", val: r.salePrice ?? "" },
                { type: r.costPrice !== "" && r.costPrice !== null ? "Number" : "String", val: r.costPrice ?? "" }
            ]);
            downloadExcelSpreadsheetXml([{ name: "Juleb_Products", headers, rows: sheetRows }], `Juleb_Products_${getLocalDateStr()}.xls`);
            showToast(`📥 تم تنزيل ملف Excel (${extractedRows.length} صنف)`);
        });

        csvBtn.addEventListener("click", () => {
            if (!extractedRows.length) return;
            const headers = ["م", "اسم الصنف", "رقم الصنف", "الباركود", "GTIN", "باركودات إضافية", "الكمية المتاحة", "سعر البيع", "سعر الشراء"];
            const rows = extractedRows.map((r, idx) => [
                idx + 1, r.name || "", r.default_code || "", r.barcode || "", r.gtin || "", r.extraBarcodes || "",
                r.qty ?? "", r.salePrice ?? "", r.costPrice ?? ""
            ]);
            downloadCsvFile(headers, rows, `Juleb_Products_${getLocalDateStr()}.csv`);
            showToast(`📄 تم تنزيل ملف CSV (${extractedRows.length} صنف)`);
        });
    }

    // -------------------------------------------------------------
    // DAILY, MONTHLY & PREVIOUS MONTHS SALES / PAYMENTS REPORT
    // -------------------------------------------------------------
    const ARABIC_MONTH_NAMES = [
        "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
        "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"
    ];

    function formatMonthArabicLabel(ym) {
        if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || "";
        const [y, m] = ym.split("-");
        const idx = parseInt(m, 10) - 1;
        return `${ARABIC_MONTH_NAMES[idx] || m} ${y}`;
    }

    function getMonthUtcBounds(ym) {
        const [yStr, mStr] = String(ym || "").split("-");
        const y = parseInt(yStr, 10);
        const m = parseInt(mStr, 10);
        const startLocal = new Date(y, m - 1, 1, 0, 0, 0, 0);
        const endLocal = new Date(y, m, 0, 23, 59, 59, 999);
        return {
            startUtc: toOdooUtcString(startLocal),
            endUtc: toOdooUtcString(endLocal),
            daysInMonth: new Date(y, m, 0).getDate()
        };
    }

    function getRecentMonthsList(countOrMode = "6") {
        const now = new Date();
        const curY = now.getFullYear();
        const curM = now.getMonth() + 1;
        const list = [];
        if (countOrMode === "ytd") {
            for (let m = curM; m >= 1; m--) {
                list.push(`${curY}-${String(m).padStart(2, "0")}`);
            }
            return list;
        }
        const n = Math.max(1, parseInt(countOrMode, 10) || 6);
        for (let i = 0; i < n; i++) {
            const d = new Date(curY, curM - 1 - i, 1);
            list.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
        }
        return list;
    }

    async function getPosOrderAndPaymentMeta() {
        if (!cachedOrderFieldsMeta) {
            try {
                cachedOrderFieldsMeta = await odooCallKw("pos.order", "fields_get", [], { attributes: ["type"] });
            } catch (_) {
                cachedOrderFieldsMeta = {};
            }
        }
        if (!cachedPaymentFieldsMeta) {
            try {
                cachedPaymentFieldsMeta = await odooCallKw("pos.payment", "fields_get", [], { attributes: ["type"] });
            } catch (_) {
                cachedPaymentFieldsMeta = {};
            }
        }
        return { ordMeta: cachedOrderFieldsMeta || {}, payMeta: cachedPaymentFieldsMeta || {} };
    }

    async function fetchDailyPaymentsReport(targetDateStr, branchOnly = true) {
        const branch = await resolvePosBranchContext();
        const { ordMeta } = await getPosOrderAndPaymentMeta();
        const prevDay = addDaysToIsoDate(targetDateStr, -1);
        const nextDay = addDaysToIsoDate(targetDateStr, 1);

        const domain = [
            ["state", "!=", "cancel"],
            ["date_order", ">=", `${prevDay} 00:00:00`],
            ["date_order", "<=", `${nextDay} 23:59:59`]
        ];
        if (branchOnly && branch && Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
            domain.push(["config_id", "in", branch.branchConfigIds]);
        } else if (branchOnly && branch && branch.configId) {
            domain.push(["config_id", "=", branch.configId]);
        }

        const orderFields = ["id", "name", "date_order", "user_id", "amount_total", "config_id", "session_id"];
        if (ordMeta && ordMeta.employee_id) orderFields.push("employee_id");

        const [rawOrders, pmRows] = await Promise.all([
            odooCallKw("pos.order", "search_read", [domain], {
                fields: orderFields,
                order: "id asc",
                limit: 5000
            }),
            odooCallKw("pos.payment.method", "search_read", [[]], {
                fields: ["id", "name", "is_cash_count"]
            }).catch(() => [])
        ]);

        const methodCashMap = new Map();
        (Array.isArray(pmRows) ? pmRows : []).forEach(m => {
            methodCashMap.set(m.id, Boolean(m.is_cash_count) || /\b(cash|نقدي|كاش|نقدية)\b/i.test(m.name || ""));
        });

        const orders = (Array.isArray(rawOrders) ? rawOrders : []).filter(o =>
            parseOdooUtcDateToLocalStr(o.date_order) === targetDateStr
        );

        const orderMap = new Map();
        orders.forEach(o => {
            const cashier = (Array.isArray(o.employee_id) && o.employee_id[1])
                ? o.employee_id[1]
                : (Array.isArray(o.user_id) && o.user_id[1] ? o.user_id[1] : "غير محدد");
            const sessName = Array.isArray(o.session_id) ? o.session_id[1] : "جلسة";
            const sessId = Array.isArray(o.session_id) ? o.session_id[0] : (o.session_id || 0);
            orderMap.set(o.id, { ...o, cashier, sessName, sessId });
        });

        const orderIds = Array.from(orderMap.keys());
        let payments = [];
        if (orderIds.length > 0) {
            for (let i = 0; i < orderIds.length; i += 500) {
                const chunk = orderIds.slice(i, i + 500);
                const pRows = await odooCallKw("pos.payment", "search_read", [
                    [["pos_order_id", "in", chunk]]
                ], {
                    fields: ["pos_order_id", "payment_method_id", "amount"],
                    limit: 5000
                });
                if (Array.isArray(pRows)) payments.push(...pRows);
            }
        }

        const methodTotals = new Map();
        const userTotals = new Map();
        const sessionTotals = new Map();

        orders.forEach(o => {
            const ord = orderMap.get(o.id);
            if (!userTotals.has(ord.cashier)) {
                userTotals.set(ord.cashier, { cashier: ord.cashier, orderCount: 0, byMethod: {}, total: 0 });
            }
            userTotals.get(ord.cashier).orderCount += 1;

            const sKey = String(ord.sessId || ord.sessName);
            if (!sessionTotals.has(sKey)) {
                sessionTotals.set(sKey, { sessionId: ord.sessId, sessionName: ord.sessName, orderCount: 0, cashTotal: 0, nonCashTotal: 0, total: 0 });
            }
            sessionTotals.get(sKey).orderCount += 1;
        });

        payments.forEach(p => {
            const oid = Array.isArray(p.pos_order_id) ? p.pos_order_id[0] : p.pos_order_id;
            const ord = orderMap.get(oid);
            if (!ord) return;
            const mid = Array.isArray(p.payment_method_id) ? p.payment_method_id[0] : p.payment_method_id;
            const mName = Array.isArray(p.payment_method_id) ? p.payment_method_id[1] : "أخرى";
            const isCash = methodCashMap.has(mid) ? methodCashMap.get(mid) : /\b(cash|نقدي|كاش|نقدية)\b/i.test(mName);
            const amt = Number(p.amount) || 0;

            if (!methodTotals.has(mName)) methodTotals.set(mName, { method: mName, isCash, count: 0, total: 0 });
            const mEntry = methodTotals.get(mName);
            mEntry.count += 1;
            mEntry.total += amt;

            const uEntry = userTotals.get(ord.cashier);
            uEntry.byMethod[mName] = (uEntry.byMethod[mName] || 0) + amt;
            uEntry.total += amt;

            const sKey = String(ord.sessId || ord.sessName);
            const sEntry = sessionTotals.get(sKey);
            if (isCash) sEntry.cashTotal += amt;
            else sEntry.nonCashTotal += amt;
            sEntry.total += amt;
        });

        const methodsList = Array.from(methodTotals.values()).sort((a, b) => b.total - a.total);
        const usersList = Array.from(userTotals.values()).sort((a, b) => b.total - a.total);
        const sessionsList = Array.from(sessionTotals.values()).sort((a, b) => b.sessionId - a.sessionId);
        const grandTotal = methodsList.reduce((s, m) => s + m.total, 0);
        const cashTotal = methodsList.filter(m => m.isCash).reduce((s, m) => s + m.total, 0);

        return {
            date: targetDateStr,
            branchName: branch.configName || branch.warehouseName || "الفرع",
            orderCount: orders.length,
            methodsList,
            usersList,
            sessionsList,
            cashTotal,
            nonCashTotal: grandTotal - cashTotal,
            grandTotal
        };
    }

    async function safeReadGroup(model, domain, aggFields, plainFields, groupby, extraKwargs = {}) {
        const kwargs = { lazy: false, ...extraKwargs };
        try {
            return await odooCallKw(model, "read_group", [domain, aggFields, groupby], kwargs);
        } catch (_) {
            try {
                return await odooCallKw(model, "read_group", [domain, plainFields, groupby], kwargs);
            } catch (__) {
                return null;
            }
        }
    }

    async function fetchMonthlySalesSummary(yearMonth, branchOnly = true, includeBreakdown = true) {
        const branch = await resolvePosBranchContext();
        const { ordMeta, payMeta } = await getPosOrderAndPaymentMeta();
        const bounds = getMonthUtcBounds(yearMonth);

        const ordDomain = [
            ["state", "!=", "cancel"],
            ["date_order", ">=", bounds.startUtc],
            ["date_order", "<=", bounds.endUtc]
        ];
        if (branchOnly && branch && Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
            ordDomain.push(["config_id", "in", branch.branchConfigIds]);
        } else if (branchOnly && branch && branch.configId) {
            ordDomain.push(["config_id", "=", branch.configId]);
        }

        const payDateField = (payMeta && payMeta.payment_date) ? "payment_date" : "create_date";
        const buildPayDomain = (useSessionConfig = false) => {
            const d = [
                [payDateField, ">=", bounds.startUtc],
                [payDateField, "<=", bounds.endUtc]
            ];
            if (payMeta && payMeta.pos_order_id) {
                d.push(["pos_order_id.state", "!=", "cancel"]);
            }
            if (branchOnly && branch) {
                const cfgIds = (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0)
                    ? branch.branchConfigIds
                    : (branch.configId ? [branch.configId] : []);
                if (cfgIds.length > 0) {
                    if (!useSessionConfig && payMeta && payMeta.pos_order_id) {
                        d.push(["pos_order_id.config_id", "in", cfgIds]);
                    } else if (payMeta && payMeta.session_id) {
                        d.push(["session_id.config_id", "in", cfgIds]);
                    }
                }
            }
            return d;
        };

        const pmRowsPromise = odooCallKw("pos.payment.method", "search_read", [[]], {
            fields: ["id", "name", "is_cash_count"]
        }).catch(() => []);

        const payGroupPromise = (async () => {
            const res1 = await safeReadGroup("pos.payment", buildPayDomain(false), ["payment_method_id", "amount:sum"], ["payment_method_id", "amount"], ["payment_method_id"]);
            if (res1 !== null) return res1;
            return await safeReadGroup("pos.payment", buildPayDomain(true), ["payment_method_id", "amount:sum"], ["payment_method_id", "amount"], ["payment_method_id"]);
        })();

        const ordTotalPromise = safeReadGroup("pos.order", ordDomain, ["amount_total:sum"], ["amount_total"], []);

        const cashierField = (ordMeta && ordMeta.employee_id) ? "employee_id" : "user_id";
        const userGroupPromise = includeBreakdown
            ? safeReadGroup("pos.order", ordDomain, [cashierField, "amount_total:sum"], [cashierField, "amount_total"], [cashierField]).then(r => r || [])
            : Promise.resolve([]);
        const dayGroupPromise = includeBreakdown
            ? safeReadGroup("pos.order", ordDomain, ["amount_total:sum"], ["amount_total"], ["date_order:day"]).then(r => r || [])
            : Promise.resolve([]);

        const [pmRows, payGroups, ordTotalGroups, userGroups, dayGroups] = await Promise.all([
            pmRowsPromise, payGroupPromise, ordTotalPromise, userGroupPromise, dayGroupPromise
        ]);

        const methodCashMap = new Map();
        (Array.isArray(pmRows) ? pmRows : []).forEach(m => {
            methodCashMap.set(m.id, Boolean(m.is_cash_count) || /\b(cash|نقدي|كاش|نقدية)\b/i.test(m.name || ""));
        });

        let methodsList = [];
        if (Array.isArray(payGroups)) {
            methodsList = payGroups.map(g => {
                const mid = Array.isArray(g.payment_method_id) ? g.payment_method_id[0] : 0;
                const mName = Array.isArray(g.payment_method_id) ? g.payment_method_id[1] : "أخرى";
                const isCash = methodCashMap.has(mid) ? methodCashMap.get(mid) : /\b(cash|نقدي|كاش|نقدية)\b/i.test(mName);
                const count = g.__count !== undefined ? Number(g.__count) : (g.payment_method_id_count || 0);
                return {
                    method: mName,
                    isCash,
                    count,
                    total: Number(g.amount) || 0
                };
            }).sort((a, b) => b.total - a.total);
        }

        let orderCount = 0;
        let orderTotal = 0;
        if (Array.isArray(ordTotalGroups) && ordTotalGroups.length > 0) {
            orderCount = Number(ordTotalGroups[0].__count || 0);
            orderTotal = Number(ordTotalGroups[0].amount_total || 0);
        }

        const payGrandTotal = methodsList.reduce((s, m) => s + m.total, 0);
        const grandTotal = payGroups !== null ? payGrandTotal : orderTotal;
        const cashTotal = methodsList.filter(m => m.isCash).reduce((s, m) => s + m.total, 0);
        const nonCashTotal = grandTotal - cashTotal;

        const usersList = (Array.isArray(userGroups) ? userGroups : []).map(g => {
            const rawVal = g[cashierField];
            const cashier = Array.isArray(rawVal) ? rawVal[1] : "غير محدد";
            const cnt = g.__count !== undefined ? Number(g.__count) : (g[`${cashierField}_count`] || 0);
            return {
                cashier,
                orderCount: cnt,
                total: Number(g.amount_total) || 0
            };
        }).sort((a, b) => b.total - a.total);

        const dailyList = (Array.isArray(dayGroups) ? dayGroups : []).map(g => {
            const dayLabel = g["date_order:day"] || "";
            const cnt = g.__count !== undefined ? Number(g.__count) : (g["date_order_count"] || 0);
            return {
                dayLabel,
                orderCount: cnt,
                total: Number(g.amount_total) || 0
            };
        }).filter(d => d.dayLabel);

        const curYm = getLocalDateStr().substring(0, 7);
        const elapsedDays = yearMonth === curYm ? Math.max(1, new Date().getDate()) : bounds.daysInMonth;

        return {
            yearMonth,
            labelAr: formatMonthArabicLabel(yearMonth),
            branchName: branch.configName || branch.warehouseName || "الفرع",
            orderCount,
            cashTotal,
            nonCashTotal,
            grandTotal: grandTotal || orderTotal,
            dailyAvg: (grandTotal || orderTotal) / elapsedDays,
            methodsList,
            usersList,
            dailyList
        };
    }

    async function fetchPreviousMonthsComparison(rangeMode = "6", branchOnly = true) {
        const months = getRecentMonthsList(rangeMode);
        const results = [];
        const batchSize = 3;
        for (let i = 0; i < months.length; i += batchSize) {
            const slice = months.slice(i, i + batchSize);
            const batchRes = await Promise.all(slice.map(ym => fetchMonthlySalesSummary(ym, branchOnly, false)));
            results.push(...batchRes);
        }

        // Sort chronological ascending temporarily to compute MoM % change, then keep newest first
        for (let i = 0; i < results.length; i++) {
            const older = results[i + 1];
            if (older && older.grandTotal > 0) {
                results[i].changePct = ((results[i].grandTotal - older.grandTotal) / older.grandTotal) * 100;
            } else {
                results[i].changePct = null;
            }
        }
        return results;
    }

    async function openDailyPaymentsModal() {
        closeActiveModal();
        currentModalType = "payments";

        const ctx = await sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() });
        const currency = ctx.currencySymbol || "ج.م";
        const todayStr = getLocalDateStr();
        const curMonthStr = todayStr.substring(0, 7);

        let activeTab = "daily"; // "daily" | "month" | "history"
        let lastDailyData = null;
        let lastMonthData = null;
        let lastHistoryData = null;

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">💳 تقارير المبيعات وطرق الدفع</h2>
                        <p class="pfs-pos-subtitle">عرض تفصيلي لمبيعات اليوم، مبيعات الشهر الحالي، ومقارنة الأشهر السابقة حسب طرق الدفع والصيادلة</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-tabs-bar">
                    <button type="button" class="pfs-tab-btn active" data-tab="daily">📅 مبيعات اليوم</button>
                    <button type="button" class="pfs-tab-btn" data-tab="month">📆 الشهر الحالي / شهر محدد</button>
                    <button type="button" class="pfs-tab-btn" data-tab="history">📊 الأشهر السابقة</button>
                </div>

                <div class="pfs-pos-field-row" style="align-items:flex-end;">
                    <div class="pfs-pos-field" id="pfsSalesDateWrap">
                        <label>التاريخ</label>
                        <input type="date" class="pfs-pos-input" id="pfsPayReportDate" value="${todayStr}">
                    </div>
                    <div class="pfs-pos-field" id="pfsSalesMonthWrap" style="display:none;">
                        <label>الشهر</label>
                        <input type="month" class="pfs-pos-input" id="pfsPayReportMonth" value="${curMonthStr}">
                    </div>
                    <div class="pfs-pos-field" id="pfsSalesRangeWrap" style="display:none;">
                        <label>الفترة</label>
                        <select class="pfs-select" id="pfsPayHistoryRange">
                            <option value="6" selected>آخر 6 شهور</option>
                            <option value="12">آخر 12 شهراً</option>
                            <option value="ytd">منذ بداية السنة (${curMonthStr.substring(0, 4)})</option>
                        </select>
                    </div>
                    <div class="pfs-pos-field">
                        <label>النطاق</label>
                        <select class="pfs-select" id="pfsPayReportScope">
                            <option value="branch" selected>الفرع / المخزن الحالي</option>
                            <option value="all">جميع نقاط البيع بالشركة</option>
                        </select>
                    </div>
                    <div class="pfs-pos-field">
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsRunPayReportBtn">🔄 عرض التقرير</button>
                    </div>
                </div>

                <div id="pfsPayReportStatus" style="font-size:12.5px;color:#cbd5e1;margin-bottom:8px;">جاري تحميل البيانات...</div>
                <div id="pfsPayReportBody"></div>
                <div class="pfs-pos-error-box" id="pfsPayReportErr" style="display:none;"></div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsExportPayXlsBtn" disabled>📥 تصدير التقرير Excel</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsClosePayBtn">إغلاق</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const dateWrap = overlay.querySelector("#pfsSalesDateWrap");
        const monthWrap = overlay.querySelector("#pfsSalesMonthWrap");
        const rangeWrap = overlay.querySelector("#pfsSalesRangeWrap");
        const dateEl = overlay.querySelector("#pfsPayReportDate");
        const monthEl = overlay.querySelector("#pfsPayReportMonth");
        const rangeEl = overlay.querySelector("#pfsPayHistoryRange");
        const scopeEl = overlay.querySelector("#pfsPayReportScope");
        const runBtn = overlay.querySelector("#pfsRunPayReportBtn");
        const statusEl = overlay.querySelector("#pfsPayReportStatus");
        const bodyEl = overlay.querySelector("#pfsPayReportBody");
        const errEl = overlay.querySelector("#pfsPayReportErr");
        const exportBtn = overlay.querySelector("#pfsExportPayXlsBtn");
        const tabBtns = overlay.querySelectorAll(".pfs-tab-btn");

        const syncControlsVisibility = () => {
            dateWrap.style.display = activeTab === "daily" ? "flex" : "none";
            monthWrap.style.display = activeTab === "month" ? "flex" : "none";
            rangeWrap.style.display = activeTab === "history" ? "flex" : "none";
            tabBtns.forEach(b => b.classList.toggle("active", b.getAttribute("data-tab") === activeTab));
        };

        const renderDailyView = (rep) => {
            statusEl.textContent = `✅ ${rep.date} (${rep.branchName}) — إجمالي الفواتير: ${rep.orderCount} | الإجمالي: ${formatMoney(rep.grandTotal)} ${currency}`;
            if (rep.orderCount === 0) {
                bodyEl.innerHTML = `<div class="pfs-pos-stat" style="text-align:center;color:#94a3b8;">لا توجد مبيعات مسجلة في هذا التاريخ.</div>`;
                return;
            }
            const methodCols = rep.methodsList.map(m => m.method);
            const kpisHtml = `
                <div class="pfs-kpi-grid">
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">إجمالي مبيعات اليوم</div><div class="pfs-kpi-val" style="color:#34d399;">${formatMoney(rep.grandTotal)} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">إجمالي الكاش</div><div class="pfs-kpi-val" style="color:#6ee7b7;">${formatMoney(rep.cashTotal)} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">شبكة / تأمين / أخرى</div><div class="pfs-kpi-val" style="color:#38bdf8;">${formatMoney(rep.nonCashTotal)} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">عدد الفواتير</div><div class="pfs-kpi-val">${rep.orderCount}</div></div>
                </div>
            `;
            const methodsTableHtml = `
                <div class="pfs-table-preview" style="margin-bottom:12px;">
                    <table>
                        <thead><tr><th>طريقة الدفع</th><th>عدد العمليات</th><th>الإجمالي (${escapeHtml(currency)})</th></tr></thead>
                        <tbody>
                            ${rep.methodsList.map(m => `
                                <tr>
                                    <td><strong>${escapeHtml(m.method)}</strong></td>
                                    <td>${m.count}</td>
                                    <td style="direction:ltr;text-align:right;font-weight:700;color:#6ee7b7;">${formatMoney(m.total)}</td>
                                </tr>
                            `).join("")}
                            <tr style="background:rgba(16,185,129,0.12);">
                                <td><strong>الإجمالي الكلي</strong></td>
                                <td><strong>${rep.methodsList.reduce((s, m) => s + m.count, 0)}</strong></td>
                                <td style="direction:ltr;text-align:right;font-weight:800;color:#34d399;">${formatMoney(rep.grandTotal)}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            `;
            const usersTableHtml = `
                <div class="pfs-table-preview" style="margin-bottom:12px;">
                    <table>
                        <thead><tr><th>المستخدم / الصيدلي</th><th>الفواتير</th>${methodCols.map(mc => `<th>${escapeHtml(mc)}</th>`).join("")}<th>الإجمالي</th></tr></thead>
                        <tbody>
                            ${rep.usersList.map(u => `
                                <tr>
                                    <td><strong>${escapeHtml(u.cashier)}</strong></td>
                                    <td>${u.orderCount}</td>
                                    ${methodCols.map(mc => `<td style="direction:ltr;text-align:right;">${formatMoney(u.byMethod[mc] || 0)}</td>`).join("")}
                                    <td style="direction:ltr;text-align:right;font-weight:800;color:#38bdf8;">${formatMoney(u.total)}</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            `;
            const sessionsTableHtml = rep.sessionsList && rep.sessionsList.length > 0 ? `
                <div class="pfs-table-preview">
                    <table>
                        <thead><tr><th>الجلسة (Session)</th><th>الفواتير</th><th>كاش</th><th>غير نقدي</th><th>الإجمالي</th></tr></thead>
                        <tbody>
                            ${rep.sessionsList.map(s => `
                                <tr>
                                    <td><strong>${escapeHtml(s.sessionName)}</strong></td>
                                    <td>${s.orderCount}</td>
                                    <td style="direction:ltr;text-align:right;color:#6ee7b7;">${formatMoney(s.cashTotal)}</td>
                                    <td style="direction:ltr;text-align:right;">${formatMoney(s.nonCashTotal)}</td>
                                    <td style="direction:ltr;text-align:right;font-weight:800;">${formatMoney(s.total)}</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            ` : "";
            bodyEl.innerHTML = kpisHtml + methodsTableHtml + usersTableHtml + sessionsTableHtml;
            exportBtn.disabled = false;
        };

        const renderMonthView = (rep) => {
            statusEl.textContent = `✅ مبيعات ${rep.labelAr} (${rep.branchName}) — الفواتير: ${rep.orderCount} | الإجمالي: ${formatMoney(rep.grandTotal)} ${currency}`;
            if (rep.orderCount === 0 && rep.grandTotal === 0) {
                bodyEl.innerHTML = `<div class="pfs-pos-stat" style="text-align:center;color:#94a3b8;">لا توجد مبيعات مسجلة في شهر ${escapeHtml(rep.labelAr)}.</div>`;
                return;
            }
            const totalForPct = rep.grandTotal || 1;
            const kpisHtml = `
                <div class="pfs-kpi-grid">
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">إجمالي مبيعات الشهر</div><div class="pfs-kpi-val" style="color:#34d399;">${formatMoney(rep.grandTotal)} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">إجمالي الكاش</div><div class="pfs-kpi-val" style="color:#6ee7b7;">${formatMoney(rep.cashTotal)} ${escapeHtml(currency)}</div><div class="pfs-kpi-sub">${((rep.cashTotal / totalForPct) * 100).toFixed(1)}% من الإجمالي</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">شبكة / تأمين / أخرى</div><div class="pfs-kpi-val" style="color:#38bdf8;">${formatMoney(rep.nonCashTotal)} ${escapeHtml(currency)}</div><div class="pfs-kpi-sub">${((rep.nonCashTotal / totalForPct) * 100).toFixed(1)}% من الإجمالي</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">عدد الفواتير / المتوسط اليومي</div><div class="pfs-kpi-val">${rep.orderCount}</div><div class="pfs-kpi-sub">متوسط يومي: ${formatMoney(rep.dailyAvg)}</div></div>
                </div>
            `;
            const methodsHtml = rep.methodsList.length > 0 ? `
                <div class="pfs-table-preview" style="margin-bottom:12px;">
                    <table>
                        <thead><tr><th>طريقة الدفع</th><th>العمليات</th><th>الإجمالي (${escapeHtml(currency)})</th><th>النسبة</th></tr></thead>
                        <tbody>
                            ${rep.methodsList.map(m => `
                                <tr>
                                    <td><strong>${escapeHtml(m.method)}</strong></td>
                                    <td>${m.count}</td>
                                    <td style="direction:ltr;text-align:right;font-weight:700;color:#6ee7b7;">${formatMoney(m.total)}</td>
                                    <td style="direction:ltr;text-align:right;">${((m.total / totalForPct) * 100).toFixed(1)}%</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            ` : "";
            const usersHtml = rep.usersList.length > 0 ? `
                <div class="pfs-table-preview" style="margin-bottom:12px;">
                    <table>
                        <thead><tr><th>المستخدم / الصيدلي</th><th>الفواتير</th><th>الإجمالي (${escapeHtml(currency)})</th><th>النسبة</th></tr></thead>
                        <tbody>
                            ${rep.usersList.map(u => `
                                <tr>
                                    <td><strong>${escapeHtml(u.cashier)}</strong></td>
                                    <td>${u.orderCount}</td>
                                    <td style="direction:ltr;text-align:right;font-weight:800;color:#38bdf8;">${formatMoney(u.total)}</td>
                                    <td style="direction:ltr;text-align:right;">${((u.total / totalForPct) * 100).toFixed(1)}%</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            ` : "";
            const dailyHtml = rep.dailyList.length > 0 ? `
                <div class="pfs-table-preview">
                    <table>
                        <thead><tr><th>اليوم</th><th>الفواتير</th><th>المبيعات (${escapeHtml(currency)})</th></tr></thead>
                        <tbody>
                            ${rep.dailyList.map(d => `
                                <tr>
                                    <td>${escapeHtml(d.dayLabel)}</td>
                                    <td>${d.orderCount}</td>
                                    <td style="direction:ltr;text-align:right;font-weight:700;">${formatMoney(d.total)}</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            ` : "";
            bodyEl.innerHTML = kpisHtml + methodsHtml + usersHtml + dailyHtml;
            exportBtn.disabled = false;
        };

        const renderHistoryView = (list) => {
            const cur = list[0] || { labelAr: "-", grandTotal: 0, cashTotal: 0, nonCashTotal: 0 };
            const prev = list[1] || null;
            const totalAll = list.reduce((s, r) => s + r.grandTotal, 0);
            const maxVal = Math.max(1, ...list.map(r => r.grandTotal));
            statusEl.textContent = `✅ مقارنة ${list.length} شهر (${cur.branchName || "الفرع"}) — إجمالي الفترة: ${formatMoney(totalAll)} ${currency}`;

            const diffTxt = prev && prev.grandTotal > 0
                ? `${cur.changePct >= 0 ? "+" : ""}${cur.changePct.toFixed(1)}% مقارنة بـ ${prev.labelAr}`
                : "الشهر الحالي";

            const kpisHtml = `
                <div class="pfs-kpi-grid">
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">مبيعات الشهر الحالي (${escapeHtml(cur.labelAr)})</div><div class="pfs-kpi-val" style="color:#34d399;">${formatMoney(cur.grandTotal)} ${escapeHtml(currency)}</div><div class="pfs-kpi-sub">${escapeHtml(diffTxt)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">الشهر السابق ${prev ? `(${escapeHtml(prev.labelAr)})` : ""}</div><div class="pfs-kpi-val" style="color:#38bdf8;">${prev ? formatMoney(prev.grandTotal) : "0.00"} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">إجمالي الفترة كاملة</div><div class="pfs-kpi-val">${formatMoney(totalAll)} ${escapeHtml(currency)}</div></div>
                    <div class="pfs-kpi-card"><div class="pfs-kpi-label">المتوسط الشهري</div><div class="pfs-kpi-val">${formatMoney(totalAll / Math.max(1, list.length))} ${escapeHtml(currency)}</div></div>
                </div>
            `;

            const tableHtml = `
                <div class="pfs-table-preview" style="max-height:300px;">
                    <table>
                        <thead><tr><th>الشهر</th><th>الفواتير</th><th>الكاش</th><th>غير نقدي</th><th>الإجمالي</th><th>التغير</th><th>المؤشر</th><th>تفاصيل</th></tr></thead>
                        <tbody>
                            ${list.map(r => {
                                const pctBar = Math.min(100, Math.round((r.grandTotal / maxVal) * 100));
                                const chHtml = r.changePct === null
                                    ? "-"
                                    : `<span style="color:${r.changePct >= 0 ? "#34d399" : "#f87171"};font-weight:700;">${r.changePct >= 0 ? "▲ +" : "▼ "}${r.changePct.toFixed(1)}%</span>`;
                                return `
                                    <tr>
                                        <td><strong>${escapeHtml(r.labelAr)}</strong></td>
                                        <td>${r.orderCount}</td>
                                        <td style="direction:ltr;text-align:right;color:#6ee7b7;">${formatMoney(r.cashTotal)}</td>
                                        <td style="direction:ltr;text-align:right;">${formatMoney(r.nonCashTotal)}</td>
                                        <td style="direction:ltr;text-align:right;font-weight:800;color:#38bdf8;">${formatMoney(r.grandTotal)}</td>
                                        <td style="direction:ltr;text-align:right;">${chHtml}</td>
                                        <td><div class="pfs-mini-bar-track"><div class="pfs-mini-bar-fill" style="width:${pctBar}%;"></div></div></td>
                                        <td><button type="button" class="pfs-pos-btn-mini accent pfs-open-month-detail" data-ym="${escapeHtml(r.yearMonth)}">عرض</button></td>
                                    </tr>
                                `;
                            }).join("")}
                        </tbody>
                    </table>
                </div>
            `;
            bodyEl.innerHTML = kpisHtml + tableHtml;
            bodyEl.querySelectorAll(".pfs-open-month-detail").forEach(btn => {
                btn.addEventListener("click", () => {
                    monthEl.value = btn.getAttribute("data-ym");
                    activeTab = "month";
                    syncControlsVisibility();
                    loadReport();
                });
            });
            exportBtn.disabled = false;
        };

        const loadReport = async () => {
            errEl.style.display = "none";
            exportBtn.disabled = true;
            runBtn.disabled = true;
            statusEl.textContent = "جاري سحب البيانات من جوليب...";
            bodyEl.innerHTML = "";

            const branchOnly = scopeEl.value === "branch";
            try {
                if (activeTab === "daily") {
                    lastDailyData = await fetchDailyPaymentsReport(dateEl.value || todayStr, branchOnly);
                    renderDailyView(lastDailyData);
                } else if (activeTab === "month") {
                    lastMonthData = await fetchMonthlySalesSummary(monthEl.value || curMonthStr, branchOnly, true);
                    renderMonthView(lastMonthData);
                } else {
                    lastHistoryData = await fetchPreviousMonthsComparison(rangeEl.value || "6", branchOnly);
                    renderHistoryView(lastHistoryData);
                }
            } catch (err) {
                errEl.textContent = `تعذّر سحب التقرير: ${err.message}`;
                errEl.style.display = "block";
                statusEl.textContent = "حدث خطأ أثناء تحميل التقرير.";
            } finally {
                runBtn.disabled = false;
            }
        };

        tabBtns.forEach(btn => {
            btn.addEventListener("click", () => {
                activeTab = btn.getAttribute("data-tab");
                syncControlsVisibility();
                loadReport();
            });
        });

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsClosePayBtn").addEventListener("click", closeActiveModal);
        runBtn.addEventListener("click", loadReport);
        dateEl.addEventListener("change", () => { if (activeTab === "daily") loadReport(); });
        monthEl.addEventListener("change", () => { if (activeTab === "month") loadReport(); });
        rangeEl.addEventListener("change", () => { if (activeTab === "history") loadReport(); });
        scopeEl.addEventListener("change", loadReport);

        exportBtn.addEventListener("click", () => {
            if (activeTab === "daily" && lastDailyData) {
                const rep = lastDailyData;
                const methodCols = rep.methodsList.map(m => m.method);
                const summaryRows = rep.methodsList.map(m => [
                    { type: "String", val: m.method },
                    { type: "Number", val: m.count },
                    { type: "Number", val: m.total }
                ]);
                const userHeaders = ["المستخدم / الصيدلي", "عدد الفواتير", ...methodCols, "الإجمالي"];
                const userRows = rep.usersList.map(u => [
                    { type: "String", val: u.cashier },
                    { type: "Number", val: u.orderCount },
                    ...methodCols.map(mc => ({ type: "Number", val: u.byMethod[mc] || 0 })),
                    { type: "Number", val: u.total }
                ]);
                downloadExcelSpreadsheetXml([
                    { name: "Daily_Methods", headers: ["طريقة الدفع", "عدد العمليات", "الإجمالي"], rows: summaryRows },
                    { name: "Daily_By_User", headers: userHeaders, rows: userRows }
                ], `Juleb_Daily_Sales_${rep.date}.xls`);
            } else if (activeTab === "month" && lastMonthData) {
                const rep = lastMonthData;
                downloadExcelSpreadsheetXml([
                    {
                        name: "Monthly_Methods",
                        headers: ["طريقة الدفع", "العمليات", "الإجمالي"],
                        rows: rep.methodsList.map(m => [{ type: "String", val: m.method }, { type: "Number", val: m.count }, { type: "Number", val: m.total }])
                    },
                    {
                        name: "Monthly_By_User",
                        headers: ["المستخدم / الصيدلي", "الفواتير", "الإجمالي"],
                        rows: rep.usersList.map(u => [{ type: "String", val: u.cashier }, { type: "Number", val: u.orderCount }, { type: "Number", val: u.total }])
                    },
                    {
                        name: "Daily_Breakdown",
                        headers: ["اليوم", "الفواتير", "الإجمالي"],
                        rows: rep.dailyList.map(d => [{ type: "String", val: d.dayLabel }, { type: "Number", val: d.orderCount }, { type: "Number", val: d.total }])
                    }
                ], `Juleb_Monthly_Sales_${rep.yearMonth}.xls`);
            } else if (activeTab === "history" && lastHistoryData) {
                downloadExcelSpreadsheetXml([
                    {
                        name: "Months_Comparison",
                        headers: ["الشهر", "اسم الشهر", "الفواتير", "الكاش", "غير نقدي", "الإجمالي", "نسبة التغير %"],
                        rows: lastHistoryData.map(r => [
                            { type: "String", val: r.yearMonth },
                            { type: "String", val: r.labelAr },
                            { type: "Number", val: r.orderCount },
                            { type: "Number", val: r.cashTotal },
                            { type: "Number", val: r.nonCashTotal },
                            { type: "Number", val: r.grandTotal },
                            { type: r.changePct !== null ? "Number" : "String", val: r.changePct !== null ? Number(r.changePct.toFixed(2)) : "-" }
                        ])
                    }
                ], `Juleb_Months_Comparison_${curMonthStr}.xls`);
            }
            showToast("📥 تم تصدير التقرير إلى Excel");
        });

        syncControlsVisibility();
        loadReport();
    }

    // -------------------------------------------------------------
    // DAILY ITEM MOVEMENT, SINGLE-ITEM CARD & DATASOLU AUTO-SYNC
    // -------------------------------------------------------------
    const ODOO_MONTH_MAP = {
        jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
        apr: "04", april: "04", may: "05", jun: "06", june: "06", jul: "07", july: "07",
        aug: "08", august: "08", sep: "09", sept: "09", september: "09",
        oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12"
    };

    function parseOdooGroupDayToIso(label, rangeObj) {
        if (rangeObj && rangeObj.from) {
            const m = String(rangeObj.from).match(/(\d{4}-\d{2}-\d{2})/);
            if (m) return m[1];
        }
        const s = String(label || "").trim();
        if (!s) return "";
        const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
        const dmyMon = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
        if (dmyMon) {
            const mm = ODOO_MONTH_MAP[dmyMon[2].toLowerCase()];
            if (mm) return `${dmyMon[3]}-${mm}-${String(dmyMon[1]).padStart(2, "0")}`;
        }
        const monDmy = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
        if (monDmy) {
            const mm = ODOO_MONTH_MAP[monDmy[1].toLowerCase()];
            if (mm) return `${monDmy[3]}-${mm}-${String(monDmy[2]).padStart(2, "0")}`;
        }
        const parsed = new Date(s);
        if (!isNaN(parsed.getTime())) return getLocalDateStr(parsed);
        return "";
    }

    let analyticsSyncInFlight = null;

    async function fetchBranchAnalyticsSnapshot(options = {}) {
        if (analyticsSyncInFlight) return await analyticsSyncInFlight;
        analyticsSyncInFlight = (async () => {
            const periodDays = Math.max(7, Math.min(730, Number(options.periodDays) || 90));
            const lookbackReceiptDays = Math.max(365, Number(options.lookbackReceiptDays) || 730);
            const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};

            onProgress(5, "جاري تحديد بيانات الفرع والمخزن...");
            const [branch, ctx, prodMeta] = await Promise.all([
                resolvePosBranchContext(true),
                sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() }),
                discoverProductFields()
            ]);

            const todayStr = getLocalDateStr();
            const startDateStr = addDaysToIsoDate(todayStr, -(periodDays - 1));
            const startUtc = toOdooUtcString(new Date(`${startDateStr}T00:00:00`));
            const endUtc = toOdooUtcString(new Date(`${todayStr}T23:59:59`));
            const receiptStartStr = addDaysToIsoDate(todayStr, -lookbackReceiptDays);
            const receiptStartUtc = toOdooUtcString(new Date(`${receiptStartStr}T00:00:00`));

            onProgress(15, "جاري سحب أرصدة المخزون الفعلي للفرع...");
            const quantRes = branch.locationId
                ? await fetchBranchStockQuantMap(branch.locationId)
                : { map: null, source: "none" };
            const quantMap = quantRes && quantRes.map ? quantRes.map : new Map();

            let lineFieldsMeta = {};
            try {
                lineFieldsMeta = await odooCallKw("pos.order.line", "fields_get", [], { attributes: ["type"] });
            } catch (_) {}
            const hasTotalCost = Boolean(lineFieldsMeta && lineFieldsMeta.total_cost);
            const hasMargin = Boolean(lineFieldsMeta && lineFieldsMeta.margin);
            const hasSubtotalIncl = Boolean(lineFieldsMeta && lineFieldsMeta.price_subtotal_incl);
            const revField = hasSubtotalIncl ? "price_subtotal_incl" : "price_subtotal";
            const lineDateField = (lineFieldsMeta && lineFieldsMeta.create_date) ? "create_date" : "write_date";

            const lineDomain = [
                ["order_id.state", "!=", "cancel"],
                ["order_id.date_order", ">=", startUtc],
                ["order_id.date_order", "<=", endUtc]
            ];
            if (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
                lineDomain.push(["order_id.config_id", "in", branch.branchConfigIds]);
            } else if (branch.configId) {
                lineDomain.push(["order_id.config_id", "=", branch.configId]);
            }

            onProgress(30, `جاري سحب حركة مبيعات الأصناف اليومية (${periodDays} يوم)...`);
            const aggFields = ["product_id", "qty:sum", `${revField}:sum`];
            const plainFields = ["product_id", "qty", revField];
            if (hasTotalCost) {
                aggFields.push("total_cost:sum");
                plainFields.push("total_cost");
            }
            if (hasMargin) {
                aggFields.push("margin:sum");
                plainFields.push("margin");
            }

            let lineGroups = null;
            try {
                lineGroups = await odooCallKw("pos.order.line", "read_group", [
                    lineDomain,
                    aggFields,
                    ["product_id", `${lineDateField}:day`]
                ], { lazy: false, context: { lang: "en_US" } });
            } catch (_) {
                try {
                    lineGroups = await odooCallKw("pos.order.line", "read_group", [
                        lineDomain,
                        plainFields,
                        ["product_id", `${lineDateField}:day`]
                    ], { lazy: false, context: { lang: "en_US" } });
                } catch (__) {
                    lineGroups = null;
                }
            }

            const dailySalesMap = new Map(); // key = `${pid}|${date}`
            const productNameHintMap = new Map();
            const addDailySale = (pid, dayStr, qty, rev, cost, cnt) => {
                if (!pid || !dayStr) return;
                const q = roundQty(qty);
                const r = Math.round((Number(rev) || 0) * 100) / 100;
                const c = Math.round((Number(cost) || 0) * 100) / 100;
                if (q === 0 && r === 0) return;
                const key = `${pid}|${dayStr}`;
                const prev = dailySalesMap.get(key) || { p: pid, d: dayStr, q: 0, r: 0, c: 0, n: 0 };
                prev.q = roundQty(prev.q + q);
                prev.r = Math.round((prev.r + r) * 100) / 100;
                prev.c = Math.round((prev.c + c) * 100) / 100;
                prev.n += Math.max(1, Number(cnt) || 1);
                dailySalesMap.set(key, prev);
            };

            if (Array.isArray(lineGroups)) {
                lineGroups.forEach(g => {
                    const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                    const pName = Array.isArray(g.product_id) ? g.product_id[1] : "";
                    if (pid && pName) productNameHintMap.set(pid, pName);
                    const dayKey = `${lineDateField}:day`;
                    const dayStr = parseOdooGroupDayToIso(g[dayKey], g.__range && g.__range[dayKey]);
                    const qty = Number(g.qty) || 0;
                    const rev = Number(g[revField]) || 0;
                    let cost = 0;
                    if (hasTotalCost && g.total_cost !== undefined) {
                        cost = Number(g.total_cost) || 0;
                    } else if (hasMargin && g.margin !== undefined && rev > 0) {
                        cost = Math.max(0, rev - (Number(g.margin) || 0));
                    }
                    const cnt = g.__count !== undefined ? Number(g.__count) : (g.product_id_count || 1);
                    addDailySale(pid, dayStr, qty, rev, cost, cnt);
                });
            } else {
                // Fallback: read pos.order then pos.order.line in chunks
                const ordDomain = [
                    ["state", "!=", "cancel"],
                    ["date_order", ">=", startUtc],
                    ["date_order", "<=", endUtc]
                ];
                if (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
                    ordDomain.push(["config_id", "in", branch.branchConfigIds]);
                } else if (branch.configId) {
                    ordDomain.push(["config_id", "=", branch.configId]);
                }
                const orders = [];
                let ordOffset = 0;
                while (orders.length < 15000) {
                    const batch = await odooCallKw("pos.order", "search_read", [ordDomain], {
                        fields: ["id", "date_order"],
                        offset: ordOffset,
                        limit: 2000,
                        order: "id asc"
                    }).catch(() => []);
                    if (!Array.isArray(batch) || batch.length === 0) break;
                    orders.push(...batch);
                    ordOffset += batch.length;
                    if (batch.length < 2000) break;
                }
                const ordDateMap = new Map();
                orders.forEach(o => ordDateMap.set(o.id, parseOdooUtcDateToLocalStr(o.date_order)));
                const orderIds = Array.from(ordDateMap.keys());
                const lineFetchFields = ["order_id", "product_id", "qty", revField];
                if (hasTotalCost) lineFetchFields.push("total_cost");
                if (hasMargin) lineFetchFields.push("margin");
                for (let i = 0; i < orderIds.length; i += 400) {
                    const chunk = orderIds.slice(i, i + 400);
                    const lines = await odooCallKw("pos.order.line", "search_read", [
                        [["order_id", "in", chunk]]
                    ], { fields: lineFetchFields, limit: 10000 }).catch(() => []);
                    if (!Array.isArray(lines)) continue;
                    lines.forEach(l => {
                        const oid = Array.isArray(l.order_id) ? l.order_id[0] : l.order_id;
                        const pid = Array.isArray(l.product_id) ? l.product_id[0] : null;
                        if (pid && Array.isArray(l.product_id) && l.product_id[1]) productNameHintMap.set(pid, l.product_id[1]);
                        const dayStr = ordDateMap.get(oid) || "";
                        const rev = Number(l[revField]) || 0;
                        const cost = hasTotalCost ? (Number(l.total_cost) || 0) : (hasMargin ? Math.max(0, rev - (Number(l.margin) || 0)) : 0);
                        addDailySale(pid, dayStr, l.qty, rev, cost, 1);
                    });
                }
            }

            onProgress(50, "جاري سحب إجماليات المبيعات اليومية وأداء الكاشير وطرق الدفع...");
            const { ordMeta, payMeta } = await getPosOrderAndPaymentMeta();
            const ordSummaryDomain = [
                ["state", "!=", "cancel"],
                ["date_order", ">=", startUtc],
                ["date_order", "<=", endUtc]
            ];
            if (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
                ordSummaryDomain.push(["config_id", "in", branch.branchConfigIds]);
            } else if (branch.configId) {
                ordSummaryDomain.push(["config_id", "=", branch.configId]);
            }

            const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

            const ordDayGroups = await safeReadGroup(
                "pos.order",
                ordSummaryDomain,
                ["amount_total:sum"],
                ["amount_total"],
                ["date_order:day"],
                { context: { lang: "en_US" } }
            ) || [];

            let ordMinMaxStats = null;
            try {
                const mmRes = await odooCallKw("pos.order", "read_group", [
                    ordSummaryDomain,
                    ["min_amt:min(amount_total)", "max_amt:max(amount_total)"],
                    []
                ], { lazy: false, context: { lang: "en_US" } });
                if (Array.isArray(mmRes) && mmRes[0]) ordMinMaxStats = mmRes[0];
            } catch (_) {
                ordMinMaxStats = null;
            }

            const dailyBranchTotals = (Array.isArray(ordDayGroups) ? ordDayGroups : []).map(g => {
                const dayStr = parseOdooGroupDayToIso(g["date_order:day"], g.__range && g.__range["date_order:day"]);
                const orders = Number(g.__count || g.date_order_count || 0);
                const revenue = round2(g.amount_total);
                return {
                    date: dayStr,
                    orders,
                    revenue,
                    avgOrderValue: orders > 0 ? round2(revenue / orders) : 0
                };
            }).filter(d => d.date).sort((a, b) => a.date.localeCompare(b.date));

            // Cashier / employee sales breakdown + per-cashier daily stats
            let cashierField = (ordMeta && ordMeta.employee_id) ? "employee_id" : "user_id";
            let cashierAggGroups = await safeReadGroup(
                "pos.order",
                ordSummaryDomain,
                [cashierField, "amount_total:sum"],
                [cashierField, "amount_total"],
                [cashierField],
                { context: { lang: "en_US" } }
            ) || [];

            if (cashierField === "employee_id") {
                const hasNamedEmployee = Array.isArray(cashierAggGroups) && cashierAggGroups.some(g => Array.isArray(g.employee_id) && g.employee_id[1]);
                if (!hasNamedEmployee && ordMeta && ordMeta.user_id) {
                    cashierField = "user_id";
                    cashierAggGroups = await safeReadGroup(
                        "pos.order",
                        ordSummaryDomain,
                        [cashierField, "amount_total:sum"],
                        [cashierField, "amount_total"],
                        [cashierField],
                        { context: { lang: "en_US" } }
                    ) || [];
                }
            }

            const cashierDayGroups = await safeReadGroup(
                "pos.order",
                ordSummaryDomain,
                [cashierField, "amount_total:sum"],
                [cashierField, "amount_total"],
                [cashierField, "date_order:day"],
                { context: { lang: "en_US" } }
            ) || [];

            const dailyCashierSales = (Array.isArray(cashierDayGroups) ? cashierDayGroups : []).map(g => {
                const rawC = g[cashierField];
                const cashier = Array.isArray(rawC) && rawC[1] ? String(rawC[1]).trim() : "غير محدد";
                const dayStr = parseOdooGroupDayToIso(g["date_order:day"], g.__range && g.__range["date_order:day"]);
                const orders = Number(g.__count !== undefined ? g.__count : (g[`${cashierField}_count`] || g.date_order_count || 0));
                const revenue = round2(g.amount_total);
                return {
                    date: dayStr,
                    cashier,
                    orders,
                    revenue,
                    avgOrderValue: orders > 0 ? round2(revenue / orders) : 0
                };
            }).filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date) || b.revenue - a.revenue);

            const cashierDailyStatMap = new Map();
            dailyCashierSales.forEach(d => {
                let entry = cashierDailyStatMap.get(d.cashier);
                if (!entry) {
                    entry = { activeDays: 0, highestDay: null, lowestDay: null, totalOrders: 0, totalRev: 0 };
                    cashierDailyStatMap.set(d.cashier, entry);
                }
                entry.totalOrders += d.orders;
                entry.totalRev = round2(entry.totalRev + d.revenue);
                if (d.revenue > 0 || d.orders > 0) {
                    entry.activeDays += 1;
                    if (!entry.highestDay || d.revenue > entry.highestDay.revenue) {
                        entry.highestDay = { date: d.date, revenue: d.revenue };
                    }
                    if (d.revenue > 0 && (!entry.lowestDay || d.revenue < entry.lowestDay.revenue)) {
                        entry.lowestDay = { date: d.date, revenue: d.revenue };
                    }
                }
            });

            const rawCashierTotals = new Map();
            (Array.isArray(cashierAggGroups) ? cashierAggGroups : []).forEach(g => {
                const rawC = g[cashierField];
                const cashier = Array.isArray(rawC) && rawC[1] ? String(rawC[1]).trim() : "غير محدد";
                const orders = Number(g.__count !== undefined ? g.__count : (g[`${cashierField}_count`] || 0));
                const revenue = round2(g.amount_total);
                const prev = rawCashierTotals.get(cashier) || { orders: 0, revenue: 0 };
                prev.orders += orders;
                prev.revenue = round2(prev.revenue + revenue);
                rawCashierTotals.set(cashier, prev);
            });
            if (rawCashierTotals.size === 0 && cashierDailyStatMap.size > 0) {
                cashierDailyStatMap.forEach((st, cashier) => {
                    rawCashierTotals.set(cashier, { orders: st.totalOrders, revenue: st.totalRev });
                });
            }

            const totalCashierRevSum = Array.from(rawCashierTotals.values()).reduce((s, c) => s + Math.max(0, c.revenue), 0);
            const cashierSales = Array.from(rawCashierTotals.entries()).map(([cashier, val]) => {
                const dayStats = cashierDailyStatMap.get(cashier);
                const activeDays = dayStats ? dayStats.activeDays : 0;
                const orders = val.orders;
                const revenue = val.revenue;
                return {
                    cashier,
                    orders,
                    revenue,
                    sharePercent: totalCashierRevSum > 0 ? round2((Math.max(0, revenue) / totalCashierRevSum) * 100) : 0,
                    avgOrderValue: orders > 0 ? round2(revenue / orders) : 0,
                    activeDays,
                    dailyAvg: activeDays > 0 ? round2(revenue / activeDays) : 0,
                    highestDayDate: dayStats && dayStats.highestDay ? dayStats.highestDay.date : null,
                    highestDayRevenue: dayStats && dayStats.highestDay ? dayStats.highestDay.revenue : 0,
                    lowestDayDate: dayStats && dayStats.lowestDay ? dayStats.lowestDay.date : null,
                    lowestDayRevenue: dayStats && dayStats.lowestDay ? dayStats.lowestDay.revenue : 0
                };
            }).sort((a, b) => b.revenue - a.revenue);

            // Payment methods breakdown (pos.payment)
            const payDateField = (payMeta && payMeta.payment_date) ? "payment_date" : "create_date";
            const buildSnapPayDomain = (useSessionConfig = false) => {
                const d = [
                    [payDateField, ">=", startUtc],
                    [payDateField, "<=", endUtc]
                ];
                if (payMeta && payMeta.pos_order_id) {
                    d.push(["pos_order_id.state", "!=", "cancel"]);
                }
                const cfgIds = (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0)
                    ? branch.branchConfigIds
                    : (branch.configId ? [branch.configId] : []);
                if (cfgIds.length > 0) {
                    if (!useSessionConfig && payMeta && payMeta.pos_order_id) {
                        d.push(["pos_order_id.config_id", "in", cfgIds]);
                    } else if (payMeta && payMeta.session_id) {
                        d.push(["session_id.config_id", "in", cfgIds]);
                    }
                }
                return d;
            };

            const [pmRows, payGroupsPrimary] = await Promise.all([
                odooCallKw("pos.payment.method", "search_read", [[]], { fields: ["id", "name", "is_cash_count"] }).catch(() => []),
                safeReadGroup("pos.payment", buildSnapPayDomain(false), ["payment_method_id", "amount:sum"], ["payment_method_id", "amount"], ["payment_method_id"])
            ]);
            const payGroups = payGroupsPrimary !== null
                ? payGroupsPrimary
                : (await safeReadGroup("pos.payment", buildSnapPayDomain(true), ["payment_method_id", "amount:sum"], ["payment_method_id", "amount"], ["payment_method_id"]) || []);

            const methodCashMap = new Map();
            (Array.isArray(pmRows) ? pmRows : []).forEach(m => {
                methodCashMap.set(m.id, Boolean(m.is_cash_count) || /\b(cash|نقدي|كاش|نقدية)\b/i.test(m.name || ""));
            });
            const rawPayList = (Array.isArray(payGroups) ? payGroups : []).map(g => {
                const mid = Array.isArray(g.payment_method_id) ? g.payment_method_id[0] : 0;
                const mName = Array.isArray(g.payment_method_id) ? g.payment_method_id[1] : "أخرى";
                const isCash = methodCashMap.has(mid) ? methodCashMap.get(mid) : /\b(cash|نقدي|كاش|نقدية)\b/i.test(mName);
                const count = Number(g.__count !== undefined ? g.__count : (g.payment_method_id_count || 0));
                const total = round2(g.amount);
                return { method: mName, isCash, count, total };
            }).sort((a, b) => b.total - a.total);
            const totalPayRev = rawPayList.reduce((s, m) => s + Math.max(0, m.total), 0);
            const paymentMethodTotals = rawPayList.map(m => ({
                ...m,
                sharePercent: totalPayRev > 0 ? round2((Math.max(0, m.total) / totalPayRev) * 100) : 0
            }));

            const totalOrdersSum = dailyBranchTotals.reduce((s, d) => s + d.orders, 0) || cashierSales.reduce((s, c) => s + c.orders, 0);
            const totalRevenueSum = round2(dailyBranchTotals.reduce((s, d) => s + d.revenue, 0) || totalCashierRevSum || totalPayRev);
            const positiveDays = dailyBranchTotals.filter(d => d.revenue > 0);
            const highestDayObj = positiveDays.length > 0 ? positiveDays.reduce((best, d) => (d.revenue > best.revenue ? d : best), positiveDays[0]) : null;
            const lowestDayObj = positiveDays.length > 0 ? positiveDays.reduce((low, d) => (d.revenue < low.revenue ? d : low), positiveDays[0]) : null;
            const cashTotalSum = round2(paymentMethodTotals.filter(m => m.isCash).reduce((s, m) => s + m.total, 0));
            const nonCashTotalSum = round2(Math.max(0, (totalPayRev > 0 ? totalPayRev : totalRevenueSum) - cashTotalSum));
            const salesSummary = {
                totalOrders: totalOrdersSum,
                totalRevenue: totalRevenueSum,
                cashTotal: cashTotalSum,
                nonCashTotal: nonCashTotalSum,
                cashSharePercent: totalPayRev > 0 ? round2((cashTotalSum / totalPayRev) * 100) : 0,
                avgOrderValue: totalOrdersSum > 0 ? round2(totalRevenueSum / totalOrdersSum) : 0,
                activeSalesDays: positiveDays.length,
                dailyAvgRevenue: positiveDays.length > 0 ? round2(totalRevenueSum / positiveDays.length) : 0,
                highestDay: highestDayObj ? { date: highestDayObj.date, revenue: highestDayObj.revenue, orders: highestDayObj.orders } : null,
                lowestDay: lowestDayObj ? { date: lowestDayObj.date, revenue: lowestDayObj.revenue, orders: lowestDayObj.orders } : null,
                minOrderValue: ordMinMaxStats && ordMinMaxStats.min_amt !== undefined ? round2(ordMinMaxStats.min_amt) : null,
                maxOrderValue: ordMinMaxStats && ordMinMaxStats.max_amt !== undefined ? round2(ordMinMaxStats.max_amt) : null,
                cashierCount: cashierSales.length
            };

            onProgress(65, "جاري فحص تواريخ دخول الأصناف والتوريدات للفرع...");
            const receiptMap = new Map(); // pid -> { firstDate, lastDate, dates: Set, totalQty }
            if (branch.locationId) {
                const branchChildLocRows = await odooCallKw("stock.location", "search_read", [
                    [["id", "child_of", branch.locationId]]
                ], { fields: ["id"] }).catch(() => []);
                const branchChildLocIds = Array.from(new Set([
                    branch.locationId,
                    ...(Array.isArray(branchChildLocRows) ? branchChildLocRows.map(l => l.id).filter(Boolean) : [])
                ]));

                let mlMeta = {};
                try {
                    mlMeta = await odooCallKw("stock.move.line", "fields_get", [], { attributes: ["type"] });
                } catch (_) {}
                const mlQtyField = (mlMeta && mlMeta.quantity) ? "quantity" : ((mlMeta && mlMeta.qty_done) ? "qty_done" : "product_uom_qty");

                let moveMeta = {};
                try {
                    moveMeta = await odooCallKw("stock.move", "fields_get", [], { attributes: ["type"] });
                } catch (_) {}
                const moveQtyField = (moveMeta && moveMeta.quantity) ? "quantity" : ((moveMeta && moveMeta.quantity_done) ? "quantity_done" : "product_uom_qty");

                const buildValidIncomingDomain = (withUsageFilter, withDateCutoff = true) => {
                    const d = [
                        ["state", "=", "done"],
                        ["location_dest_id", "in", branchChildLocIds],
                        ["location_id", "not in", branchChildLocIds]
                    ];
                    if (withDateCutoff) {
                        d.push(["date", ">=", receiptStartUtc]);
                    }
                    if (withUsageFilter) {
                        d.push(["location_id.usage", "in", ["supplier", "internal", "transit"]]);
                    }
                    return d;
                };

                const recordReceipt = (pid, dayStr, qty) => {
                    if (!pid || !dayStr) return;
                    let entry = receiptMap.get(pid);
                    if (!entry) {
                        entry = { firstDate: dayStr, lastDate: dayStr, dates: new Set(), totalQty: 0 };
                        receiptMap.set(pid, entry);
                    }
                    if (dayStr < entry.firstDate) entry.firstDate = dayStr;
                    if (dayStr > entry.lastDate) entry.lastDate = dayStr;
                    entry.dates.add(dayStr);
                    entry.totalQty = roundQty(entry.totalQty + (Number(qty) || 0));
                };

                // 1) Try stock.move.line read_group first (using valid `in` / `not in` operators — NEVER invalid `not child_of`)
                let incomingGroups = await safeReadGroup(
                    "stock.move.line",
                    buildValidIncomingDomain(true, true),
                    ["product_id", `${mlQtyField}:sum`],
                    ["product_id", mlQtyField],
                    ["product_id", "date:day"],
                    { context: { lang: "en_US" } }
                );
                let usedModel = "stock.move.line";
                let usedQtyField = mlQtyField;

                if (incomingGroups === null) {
                    incomingGroups = await safeReadGroup(
                        "stock.move.line",
                        buildValidIncomingDomain(false, true),
                        ["product_id", `${mlQtyField}:sum`],
                        ["product_id", mlQtyField],
                        ["product_id", "date:day"],
                        { context: { lang: "en_US" } }
                    );
                }

                // 2) Fallback to stock.move read_group
                if (incomingGroups === null) {
                    usedModel = "stock.move";
                    usedQtyField = moveQtyField;
                    incomingGroups = await safeReadGroup(
                        "stock.move",
                        buildValidIncomingDomain(true, true),
                        ["product_id", `${moveQtyField}:sum`],
                        ["product_id", moveQtyField],
                        ["product_id", "date:day"],
                        { context: { lang: "en_US" } }
                    );
                    if (incomingGroups === null) {
                        incomingGroups = await safeReadGroup(
                            "stock.move",
                            buildValidIncomingDomain(false, true),
                            ["product_id", `${moveQtyField}:sum`],
                            ["product_id", moveQtyField],
                            ["product_id", "date:day"],
                            { context: { lang: "en_US" } }
                        );
                    }
                }

                if (Array.isArray(incomingGroups)) {
                    incomingGroups.forEach(g => {
                        const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                        const dayStr = parseOdooGroupDayToIso(g["date:day"], g.__range && g.__range["date:day"]);
                        recordReceipt(pid, dayStr, g[usedQtyField]);
                    });
                } else {
                    // 3) Fallback search_read
                    const moves = await odooCallKw("stock.move.line", "search_read", [buildValidIncomingDomain(false, true)], {
                        fields: ["product_id", "date", mlQtyField],
                        order: "date desc",
                        limit: 15000
                    }).catch(() => []);
                    if (Array.isArray(moves)) {
                        moves.forEach(m => {
                            const pid = Array.isArray(m.product_id) ? m.product_id[0] : null;
                            const dayStr = parseOdooUtcDateToLocalStr(m.date);
                            recordReceipt(pid, dayStr, m[mlQtyField]);
                        });
                    }
                }

                // 4) Full-history backfill for stocked items older than receiptStartUtc
                const stockedMissingReceiptIds = [];
                quantMap.forEach((q, pid) => {
                    if (q && (q.onHand > 0 || q.available > 0) && !receiptMap.has(pid)) {
                        stockedMissingReceiptIds.push(pid);
                    }
                });

                if (stockedMissingReceiptIds.length > 0) {
                    onProgress(70, `جاري استكمال تواريخ التوريد الأقدم لـ ${stockedMissingReceiptIds.length} صنف متوفر...`);
                    for (let i = 0; i < stockedMissingReceiptIds.length; i += 400) {
                        const chunk = stockedMissingReceiptIds.slice(i, i + 400);
                        const histDomWithUsage = [
                            ["product_id", "in", chunk],
                            ...buildValidIncomingDomain(true, false)
                        ];
                        const histDomPlain = [
                            ["product_id", "in", chunk],
                            ...buildValidIncomingDomain(false, false)
                        ];

                        let minMaxGroups = null;
                        try {
                            minMaxGroups = await odooCallKw("stock.move.line", "read_group", [
                                histDomWithUsage,
                                ["product_id", "first_dt:min(date)", "last_dt:max(date)", `${mlQtyField}:sum`],
                                ["product_id"]
                            ], { lazy: false, context: { lang: "en_US" } });
                        } catch (_) {
                            minMaxGroups = null;
                        }

                        if (Array.isArray(minMaxGroups) && minMaxGroups.length > 0) {
                            minMaxGroups.forEach(g => {
                                const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                                const fDt = g.first_dt ? parseOdooUtcDateToLocalStr(g.first_dt) : "";
                                const lDt = g.last_dt ? parseOdooUtcDateToLocalStr(g.last_dt) : "";
                                const cnt = Number(g.__count || g.product_id_count || 1);
                                const qTotal = Number(g[mlQtyField]) || 0;
                                if (pid && (fDt || lDt)) {
                                    receiptMap.set(pid, {
                                        firstDate: fDt || lDt,
                                        lastDate: lDt || fDt,
                                        dates: new Set(Array.from({ length: Math.max(1, cnt) }, (_, idx) => idx === 0 ? (lDt || fDt) : `${lDt || fDt}#${idx}`)),
                                        totalQty: roundQty(qTotal)
                                    });
                                }
                            });
                        } else {
                            let dayGroups = await safeReadGroup(
                                "stock.move.line",
                                histDomWithUsage,
                                ["product_id", `${mlQtyField}:sum`],
                                ["product_id", mlQtyField],
                                ["product_id", "date:day"],
                                { context: { lang: "en_US" } }
                            );
                            if (dayGroups === null) {
                                dayGroups = await safeReadGroup(
                                    "stock.move.line",
                                    histDomPlain,
                                    ["product_id", `${mlQtyField}:sum`],
                                    ["product_id", mlQtyField],
                                    ["product_id", "date:day"],
                                    { context: { lang: "en_US" } }
                                );
                            }
                            if (Array.isArray(dayGroups)) {
                                dayGroups.forEach(g => {
                                    const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                                    const dayStr = parseOdooGroupDayToIso(g["date:day"], g.__range && g.__range["date:day"]);
                                    recordReceipt(pid, dayStr, g[mlQtyField]);
                                });
                            }
                        }
                    }
                }
            }

            onProgress(74, "جاري فحص تاريخ آخر بيع للأصناف غير المباعة بالفرع...");
            const lastSaleDateMap = new Map();
            dailySalesMap.forEach(s => {
                if (s.q > 0 && s.d) {
                    const prev = lastSaleDateMap.get(s.p);
                    if (!prev || s.d > prev) lastSaleDateMap.set(s.p, s.d);
                }
            });

            const unsoldStockedIds = [];
            quantMap.forEach((q, pid) => {
                if (q && (q.onHand > 0 || q.available > 0) && !lastSaleDateMap.has(pid)) {
                    unsoldStockedIds.push(pid);
                }
            });

            if (unsoldStockedIds.length > 0) {
                for (let i = 0; i < unsoldStockedIds.length; i += 400) {
                    const chunk = unsoldStockedIds.slice(i, i + 400);
                    const histDomain = [
                        ["product_id", "in", chunk],
                        ["order_id.state", "!=", "cancel"],
                        ["order_id.date_order", ">=", receiptStartUtc]
                    ];
                    if (Array.isArray(branch.branchConfigIds) && branch.branchConfigIds.length > 0) {
                        histDomain.push(["order_id.config_id", "in", branch.branchConfigIds]);
                    } else if (branch.configId) {
                        histDomain.push(["order_id.config_id", "=", branch.configId]);
                    }

                    let maxGroups = null;
                    try {
                        maxGroups = await odooCallKw("pos.order.line", "read_group", [
                            histDomain,
                            ["product_id", `${lineDateField}:max`],
                            ["product_id"]
                        ], { lazy: false, context: { lang: "en_US" } });
                    } catch (_) {
                        maxGroups = null;
                    }

                    if (Array.isArray(maxGroups)) {
                        maxGroups.forEach(g => {
                            const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                            const rawDt = g[lineDateField];
                            const dayStr = rawDt ? parseOdooUtcDateToLocalStr(rawDt) : "";
                            if (pid && dayStr) {
                                const prev = lastSaleDateMap.get(pid);
                                if (!prev || dayStr > prev) lastSaleDateMap.set(pid, dayStr);
                            }
                        });
                    } else {
                        const dayGroups = await odooCallKw("pos.order.line", "read_group", [
                            histDomain,
                            ["product_id"],
                            ["product_id", `${lineDateField}:day`]
                        ], { lazy: false, context: { lang: "en_US" } }).catch(() => null);
                        if (Array.isArray(dayGroups)) {
                            const dk = `${lineDateField}:day`;
                            dayGroups.forEach(g => {
                                const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                                const dayStr = parseOdooGroupDayToIso(g[dk], g.__range && g.__range[dk]);
                                if (pid && dayStr) {
                                    const prev = lastSaleDateMap.get(pid);
                                    if (!prev || dayStr > prev) lastSaleDateMap.set(pid, dayStr);
                                }
                            });
                        }
                    }
                }
            }

            onProgress(80, "جاري سحب بيانات الأصناف والأسعار والتكلفة والـ GTIN...");
            const allProductIdsSet = new Set();
            quantMap.forEach((q, pid) => { if (q && (q.onHand !== 0 || q.available !== 0)) allProductIdsSet.add(pid); });
            dailySalesMap.forEach(s => allProductIdsSet.add(s.p));
            receiptMap.forEach((_, pid) => allProductIdsSet.add(pid));

            const allProductIds = Array.from(allProductIdsSet);
            const productDetailMap = new Map();
            const tmplToProdMap = new Map();
            let costAllowed = true;
            const wantedProdFields = ["id", "name", "default_code", "barcode", "product_tmpl_id", "categ_id", "lst_price", "create_date", "type", "detailed_type", "is_storable", ...prodMeta.costFields, ...prodMeta.gtinFields];
            let prodFields = wantedProdFields.filter((f, idx, arr) => (f === "id" || f === "name" || prodMeta.allKeys.has(f)) && arr.indexOf(f) === idx);
            const rpcCtx = {};
            if (branch.warehouseId) rpcCtx.warehouse = branch.warehouseId;
            if (branch.locationId) rpcCtx.location = branch.locationId;

            for (let i = 0; i < allProductIds.length; i += 400) {
                const chunk = allProductIds.slice(i, i + 400);
                let rows = [];
                try {
                    rows = await odooCallKw("product.product", "read", [chunk], { fields: prodFields, context: rpcCtx });
                } catch (err) {
                    if (costAllowed && /access|denied|standard_price|صلاحية/i.test(err.message || "")) {
                        costAllowed = false;
                        prodFields = prodFields.filter(f => !prodMeta.costFields.includes(f));
                        rows = await odooCallKw("product.product", "read", [chunk], { fields: prodFields, context: rpcCtx }).catch(() => []);
                    }
                }
                if (Array.isArray(rows)) {
                    rows.forEach(p => {
                        productDetailMap.set(p.id, p);
                        const tid = Array.isArray(p.product_tmpl_id) ? p.product_tmpl_id[0] : p.product_tmpl_id;
                        if (tid) {
                            if (!tmplToProdMap.has(tid)) tmplToProdMap.set(tid, []);
                            tmplToProdMap.get(tid).push(p.id);
                        }
                    });
                }
            }

            const extraBarcodeMap = new Map();
            for (let i = 0; i < allProductIds.length; i += 400) {
                const chunk = allProductIds.slice(i, i + 400);
                const chunkTmplMap = new Map();
                chunk.forEach(pid => {
                    const p = productDetailMap.get(pid);
                    const tid = p ? (Array.isArray(p.product_tmpl_id) ? p.product_tmpl_id[0] : p.product_tmpl_id) : null;
                    if (tid) {
                        if (!chunkTmplMap.has(tid)) chunkTmplMap.set(tid, []);
                        chunkTmplMap.get(tid).push(pid);
                    }
                });
                try {
                    const partMap = await fetchExtraBarcodesForProducts(chunk, chunkTmplMap, prodMeta);
                    partMap.forEach((codes, pid) => extraBarcodeMap.set(pid, codes));
                } catch (_) {}
            }

            onProgress(92, "جاري تجهيز الحزمة وإرسالها للسيرفر المحلي...");
            const validProductIdsSet = new Set();
            const products = [];
            allProductIds.forEach(pid => {
                const p = productDetailMap.get(pid) || {};
                const q = quantMap.get(pid) || { onHand: 0, available: 0 };
                const rec = receiptMap.get(pid) || null;
                const extraCodes = extraBarcodeMap.get(pid) || [];
                const resolvedCodes = resolveProductBarcodeAndGtin(p, extraCodes, prodMeta);
                const barcode = resolvedCodes.barcode || "";
                const gtinVal = resolvedCodes.gtin || "";
                const extraList = resolvedCodes.extraBarcodes
                    ? resolvedCodes.extraBarcodes.split("|").map(s => s.trim()).filter(Boolean)
                    : [];
                const resolvedName = p.name || productNameHintMap.get(pid) || `صنف #${pid}`;
                if (!isRealInventoryProduct({ ...p, name: resolvedName }, { requireCode: false, resolvedBarcode: barcode, resolvedGtin: gtinVal })) {
                    return;
                }
                validProductIdsSet.add(pid);

                let costVal = 0;
                if (costAllowed) {
                    for (const cf of prodMeta.costFields) {
                        if (p[cf] !== undefined && p[cf] !== null && p[cf] !== false) {
                            costVal = Number(p[cf]) || 0;
                            break;
                        }
                    }
                }
                const catName = Array.isArray(p.categ_id) ? p.categ_id[1] : "عام";
                const createdDate = p.create_date ? parseOdooUtcDateToLocalStr(p.create_date) : null;

                products.push({
                    id: pid,
                    name: resolvedName,
                    code: p.default_code && typeof p.default_code === "string" ? p.default_code : "",
                    barcode,
                    gtin: gtinVal,
                    extraBarcodes: extraList,
                    category: catName || "عام",
                    salePrice: p.lst_price !== undefined ? Number(p.lst_price) || 0 : 0,
                    costPrice: Math.round(costVal * 100) / 100,
                    onHand: roundQty(q.onHand),
                    available: roundQty(q.available),
                    createdDate,
                    firstReceiptDate: rec ? rec.firstDate : null,
                    lastReceiptDate: rec ? rec.lastDate : null,
                    lastSaleDate: lastSaleDateMap.get(pid) || null,
                    receiptCount: rec ? rec.dates.size : 0,
                    totalReceivedQty: rec ? rec.totalQty : 0
                });
            });

            const dailyItemSales = Array.from(dailySalesMap.values())
                .filter(row => validProductIdsSet.has(row.p))
                .sort((a, b) => a.d.localeCompare(b.d));
            const prodCostMap = new Map(products.map(p => [p.id, p.costPrice]));
            dailyItemSales.forEach(row => {
                if (!row.c && row.q > 0) {
                    const uc = prodCostMap.get(row.p) || 0;
                    if (uc > 0) row.c = Math.round(row.q * uc * 100) / 100;
                }
            });

            const branchName = branch.warehouseName || branch.configName || "الفرع";
            const syncedAt = Date.now();
            const syncedAtIso = new Date(syncedAt).toISOString();
            const snapshot = {
                version: 2,
                syncedAt,
                syncedAtIso,
                branchName,
                periodDays,
                lookbackReceiptDays,
                startDate: startDateStr,
                endDate: todayStr,
                branch: {
                    name: branchName,
                    configName: branch.configName || "",
                    warehouseId: branch.warehouseId || null,
                    locationId: branch.locationId || null,
                    branchConfigIds: branch.branchConfigIds || []
                },
                currencySymbol: ctx.currencySymbol || "ر.س",
                productsCount: products.length,
                dailySalesCount: dailyItemSales.length,
                products,
                dailyItemSales,
                dailyBranchTotals,
                cashierSales,
                dailyCashierSales,
                paymentMethodTotals,
                salesSummary
            };

            const saveRes = await sendBgMessage("SAVE_ANALYTICS_SNAPSHOT", snapshot);
            onProgress(100, saveRes && saveRes.savedToServer ? "✅ تمت المزامنة مع السيرفر الموحّد بنجاح" : "⚠️ تم السحب (تعذّر الحفظ في السيرفر المحلي)");
            return { ok: true, savedToServer: Boolean(saveRes && saveRes.savedToServer), snapshot };
        })();

        try {
            return await analyticsSyncInFlight;
        } finally {
            analyticsSyncInFlight = null;
        }
    }

    async function lookupProductByBarcodeInJuleb(payload = {}) {
        try {
            if (isLoginPage()) {
                return { ok: false, error: "يجب تسجيل الدخول في جوليب أولاً." };
            }
            const rawInput = String(payload.code || "").trim();
            if (!rawInput) return { ok: false, error: "الباركود فارغ" };

            const parsed = parseGs1OrBarcode(rawInput);
            const baseCode = (parsed && parsed.gtin) ? parsed.gtin : sanitizeBarcodeOrGtin(rawInput) || rawInput;
            const candidatesSet = new Set([rawInput, baseCode]);
            if (/^\d{13}$/.test(baseCode)) candidatesSet.add("0" + baseCode);
            if (/^0\d{13}$/.test(baseCode)) candidatesSet.add(baseCode.slice(1));
            const candidates = Array.from(candidatesSet).filter(Boolean);

            const [branch, prodMeta] = await Promise.all([detectActiveBranchInfo(), getProductModelMeta()]);
            const searchFields = ["barcode", "default_code", ...prodMeta.gtinFields].filter((f, i, a) =>
                (f === "barcode" || f === "default_code" || prodMeta.allKeys.has(f)) && a.indexOf(f) === i
            );

            const wantedFields = ["id", "name", "default_code", "barcode", "product_tmpl_id", "categ_id", "lst_price", "type", "detailed_type", "is_storable", ...prodMeta.costFields, ...prodMeta.gtinFields]
                .filter((f, i, a) => (f === "id" || f === "name" || prodMeta.allKeys.has(f)) && a.indexOf(f) === i);

            const rpcCtx = {};
            if (branch.warehouseId) rpcCtx.warehouse = branch.warehouseId;
            if (branch.locationId) rpcCtx.location = branch.locationId;

            let matched = [];
            if (searchFields.length > 0) {
                const domain = [];
                for (let i = 0; i < searchFields.length - 1; i++) domain.push("|");
                searchFields.forEach(sf => domain.push([sf, "in", candidates]));
                try {
                    matched = await odooCallKw("product.product", "search_read", [domain], {
                        fields: wantedFields,
                        limit: 5,
                        context: rpcCtx
                    });
                } catch (err) {
                    const safeFields = wantedFields.filter(f => !prodMeta.costFields.includes(f));
                    matched = await odooCallKw("product.product", "search_read", [domain], {
                        fields: safeFields,
                        limit: 5,
                        context: rpcCtx
                    }).catch(() => []);
                }
            }

            if (!Array.isArray(matched) || matched.length === 0) {
                try {
                    const packRows = await odooCallKw("product.packaging", "search_read", [
                        [["barcode", "in", candidates]]
                    ], { fields: ["product_id", "barcode"], limit: 5 });
                    const packPids = (packRows || []).map(r => Array.isArray(r.product_id) ? r.product_id[0] : r.product_id).filter(Boolean);
                    if (packPids.length > 0) {
                        matched = await odooCallKw("product.product", "read", [packPids], {
                            fields: wantedFields.filter(f => !prodMeta.costFields.includes(f)),
                            context: rpcCtx
                        }).catch(() => []);
                    }
                } catch (_) {}
            }

            if (!Array.isArray(matched) || matched.length === 0) {
                return { ok: true, notFound: true, parsedCode: baseCode };
            }

            const prod = matched[0];
            let onHand = 0;
            let available = 0;
            if (branch.locationId) {
                try {
                    const quants = await odooCallKw("stock.quant", "read_group", [
                        [["product_id", "=", prod.id], ["location_id", "child_of", branch.locationId], ["location_id.usage", "=", "internal"]],
                        ["product_id", "quantity", "reserved_quantity"],
                        ["product_id"]
                    ], { lazy: false });
                    if (Array.isArray(quants) && quants[0]) {
                        onHand = roundQty(quants[0].quantity);
                        available = roundQty(onHand - roundQty(quants[0].reserved_quantity));
                    }
                } catch (_) {}
            }

            let costVal = 0;
            for (const cf of prodMeta.costFields) {
                if (prod[cf] !== undefined && prod[cf] !== null && prod[cf] !== false) {
                    costVal = Number(prod[cf]) || 0;
                    break;
                }
            }

            let extraCodes = [];
            try {
                const tmplMap = new Map();
                const tid = Array.isArray(prod.product_tmpl_id) ? prod.product_tmpl_id[0] : prod.product_tmpl_id;
                if (tid) tmplMap.set(tid, [prod.id]);
                const exMap = await fetchExtraBarcodesForProducts([prod.id], tmplMap, prodMeta);
                extraCodes = exMap.get(prod.id) || [];
            } catch (_) {}

            const resolvedCodes = resolveProductBarcodeAndGtin(prod, extraCodes, prodMeta);
            const extraList = resolvedCodes.extraBarcodes
                ? resolvedCodes.extraBarcodes.split("|").map(s => s.trim()).filter(Boolean)
                : [];

            return {
                ok: true,
                notFound: false,
                parsedCode: baseCode,
                product: {
                    id: prod.id,
                    name: prod.name || `صنف #${prod.id}`,
                    code: prod.default_code && typeof prod.default_code === "string" ? prod.default_code : "",
                    barcode: resolvedCodes.barcode || baseCode,
                    gtin: resolvedCodes.gtin || "",
                    extraBarcodes: extraList,
                    category: Array.isArray(prod.categ_id) ? prod.categ_id[1] : "عام",
                    salePrice: prod.lst_price !== undefined ? Number(prod.lst_price) || 0 : 0,
                    costPrice: Math.round(costVal * 100) / 100,
                    onHand,
                    available
                }
            };
        } catch (err) {
            return { ok: false, error: err && err.message ? err.message : String(err) };
        }
    }

    async function fetchSingleItemMovementCard(options = {}) {
        const branch = await resolvePosBranchContext();
        let productId = options.productId ? Number(options.productId) : null;
        const queryText = String(options.productName || options.query || "").trim();
        const barcodeText = sanitizeBarcodeOrGtin(options.barcode || "");
        const daysBack = options.daysBack !== undefined ? Number(options.daysBack) : 180;

        const prodMeta = await discoverProductFields();
        const searchFields = ["id", "name", "default_code", "barcode", "categ_id", "lst_price", "create_date", ...prodMeta.costFields];
        const validFields = searchFields.filter((f, idx, arr) => (f === "id" || f === "name" || prodMeta.allKeys.has(f)) && arr.indexOf(f) === idx);

        let productRow = null;
        if (productId) {
            const rows = await odooCallKw("product.product", "read", [[productId]], { fields: validFields }).catch(() => []);
            if (Array.isArray(rows) && rows[0]) productRow = rows[0];
        } else {
            let domain = [];
            if (barcodeText) {
                domain = ["|", ["barcode", "=", barcodeText], ["default_code", "=", barcodeText]];
            } else if (queryText) {
                domain = ["|", "|", ["name", "ilike", queryText], ["default_code", "ilike", queryText], ["barcode", "=", queryText]];
            }
            if (domain.length > 0) {
                const rows = await odooCallKw("product.product", "search_read", [domain], { fields: validFields, limit: 10 }).catch(() => []);
                if (Array.isArray(rows) && rows[0]) {
                    productRow = rows[0];
                    productId = productRow.id;
                }
            }
        }

        if (!productId || !productRow) {
            return { ok: false, error: "لم يتم العثور على الصنف في جوليب." };
        }

        let currentStock = 0;
        if (branch.locationId) {
            const qRows = await odooCallKw("stock.quant", "search_read", [
                [["product_id", "=", productId], ["location_id", "child_of", branch.locationId], ["location_id.usage", "=", "internal"]]
            ], { fields: ["quantity"] }).catch(() => []);
            if (Array.isArray(qRows)) {
                currentStock = roundQty(qRows.reduce((s, r) => s + (Number(r.quantity) || 0), 0));
            }
        }

        const todayStr = getLocalDateStr();
        const startDateStr = daysBack > 0 ? addDaysToIsoDate(todayStr, -daysBack) : null;
        const startUtc = startDateStr ? toOdooUtcString(new Date(`${startDateStr}T00:00:00`)) : null;

        let mlFields = {};
        try {
            mlFields = await odooCallKw("stock.move.line", "fields_get", [], { attributes: ["type"] });
        } catch (_) {}
        const mlQtyField = (mlFields && mlFields.quantity) ? "quantity" : ((mlFields && mlFields.qty_done) ? "qty_done" : "product_uom_qty");
        const mlDomain = [["product_id", "=", productId], ["state", "=", "done"]];
        if (startUtc) mlDomain.push(["date", ">=", startUtc]);
        if (branch.locationId) {
            mlDomain.push("|", ["location_id", "child_of", branch.locationId], ["location_dest_id", "child_of", branch.locationId]);
        }

        const mlSelectFields = ["id", "date", "location_id", "location_dest_id", mlQtyField, "reference", "picking_id", "move_id"].filter(f => mlFields && mlFields[f]);
        let moveLines = await odooCallKw("stock.move.line", "search_read", [mlDomain], {
            fields: mlSelectFields.length ? mlSelectFields : ["id", "date", "location_id", "location_dest_id", mlQtyField],
            order: "date asc, id asc",
            limit: 2000
        }).catch(() => []);

        if (!Array.isArray(moveLines)) moveLines = [];

        const locIds = new Set();
        const pickingIds = new Set();
        moveLines.forEach(m => {
            if (Array.isArray(m.location_id) && m.location_id[0]) locIds.add(m.location_id[0]);
            if (Array.isArray(m.location_dest_id) && m.location_dest_id[0]) locIds.add(m.location_dest_id[0]);
            if (Array.isArray(m.picking_id) && m.picking_id[0]) pickingIds.add(m.picking_id[0]);
        });

        const [locRows, pickRows, branchChildLocs] = await Promise.all([
            locIds.size > 0
                ? odooCallKw("stock.location", "read", [Array.from(locIds)], { fields: ["id", "name", "complete_name", "usage"] }).catch(() => [])
                : Promise.resolve([]),
            pickingIds.size > 0
                ? odooCallKw("stock.picking", "read", [Array.from(pickingIds)], { fields: ["id", "name", "origin", "partner_id", "picking_type_id"] }).catch(() => [])
                : Promise.resolve([]),
            branch.locationId
                ? odooCallKw("stock.location", "search_read", [[["id", "child_of", branch.locationId]]], { fields: ["id"] }).catch(() => [])
                : Promise.resolve([])
        ]);

        const locMap = new Map((Array.isArray(locRows) ? locRows : []).map(l => [l.id, l]));
        const pickMap = new Map((Array.isArray(pickRows) ? pickRows : []).map(pk => [pk.id, pk]));
        const branchLocSet = new Set((Array.isArray(branchChildLocs) ? branchChildLocs : []).map(l => l.id));
        if (branch.locationId) branchLocSet.add(branch.locationId);

        const entries = [];
        const dailyMap = new Map();
        let totalIn = 0;
        let totalOut = 0;
        let totalPurchaseIn = 0;
        let totalTransferIn = 0;
        let totalCustomerReturn = 0;
        let totalSalesOut = 0;
        let totalTransferOut = 0;
        let totalSupplierReturn = 0;
        let totalAdjIn = 0;
        let totalAdjOut = 0;
        let firstReceiptDate = null;
        let lastReceiptDate = null;
        const receiptDates = new Set();

        moveLines.forEach(m => {
            const srcId = Array.isArray(m.location_id) ? m.location_id[0] : null;
            const dstId = Array.isArray(m.location_dest_id) ? m.location_dest_id[0] : null;
            const srcInBranch = srcId ? branchLocSet.has(srcId) : false;
            const dstInBranch = dstId ? branchLocSet.has(dstId) : false;
            if (srcInBranch && dstInBranch) return; // internal shelf transfer inside same branch

            const rawQty = roundQty(m[mlQtyField]);
            if (rawQty <= 0) return;

            const srcLoc = locMap.get(srcId) || {};
            const dstLoc = locMap.get(dstId) || {};
            const pick = Array.isArray(m.picking_id) ? pickMap.get(m.picking_id[0]) : null;
            const dateTime = formatOdooUtcToLocalTimeLabel(m.date);
            const dateOnly = parseOdooUtcDateToLocalStr(m.date);

            let qtyIn = 0;
            let qtyOut = 0;
            let kind = "adjustment";
            let kindLabel = "حركة مخزنية";
            let counterparty = "";

            if (dstInBranch && !srcInBranch) {
                qtyIn = rawQty;
                totalIn = roundQty(totalIn + qtyIn);
                const srcUsage = srcLoc.usage || "";
                if (srcUsage === "supplier") {
                    kind = "purchase_in";
                    kindLabel = "توريد / شراء من مورد";
                    totalPurchaseIn = roundQty(totalPurchaseIn + qtyIn);
                } else if (srcUsage === "customer") {
                    kind = "customer_return";
                    kindLabel = "مرتجع من عميل";
                    totalCustomerReturn = roundQty(totalCustomerReturn + qtyIn);
                } else if (srcUsage === "inventory") {
                    kind = "inventory_adj";
                    kindLabel = "تسوية جرد (زيادة)";
                    totalAdjIn = roundQty(totalAdjIn + qtyIn);
                } else {
                    kind = "transfer_in";
                    kindLabel = "تحويل وارد من مخزن";
                    totalTransferIn = roundQty(totalTransferIn + qtyIn);
                }
                if (kind === "purchase_in" || kind === "transfer_in") {
                    if (!firstReceiptDate || dateOnly < firstReceiptDate) firstReceiptDate = dateOnly;
                    if (!lastReceiptDate || dateOnly > lastReceiptDate) lastReceiptDate = dateOnly;
                    receiptDates.add(dateOnly);
                }
                counterparty = (pick && Array.isArray(pick.partner_id) && pick.partner_id[1]) || srcLoc.complete_name || srcLoc.name || "";
            } else if (srcInBranch && !dstInBranch) {
                qtyOut = rawQty;
                totalOut = roundQty(totalOut + qtyOut);
                const dstUsage = dstLoc.usage || "";
                if (dstUsage === "customer") {
                    kind = "sale_out";
                    kindLabel = "مبيعات عميل";
                    totalSalesOut = roundQty(totalSalesOut + qtyOut);
                } else if (dstUsage === "supplier") {
                    kind = "supplier_return";
                    kindLabel = "مرتجع لمورد";
                    totalSupplierReturn = roundQty(totalSupplierReturn + qtyOut);
                } else if (dstUsage === "inventory") {
                    kind = "inventory_adj";
                    kindLabel = "تسوية جرد (خصم)";
                    totalAdjOut = roundQty(totalAdjOut + qtyOut);
                } else {
                    kind = "transfer_out";
                    kindLabel = "تحويل صادر لمخزن آخر";
                    totalTransferOut = roundQty(totalTransferOut + qtyOut);
                }
                counterparty = (pick && Array.isArray(pick.partner_id) && pick.partner_id[1]) || dstLoc.complete_name || dstLoc.name || "";
            } else {
                return;
            }

            const ref = (m.reference || (pick && (pick.name || pick.origin)) || (Array.isArray(m.move_id) ? m.move_id[1] : "")) || "";
            entries.push({
                id: m.id,
                date: dateOnly,
                dateTime,
                kind,
                kindLabel,
                reference: ref,
                counterparty,
                qtyIn,
                qtyOut,
                balanceAfter: 0
            });

            const dPrev = dailyMap.get(dateOnly) || {
                date: dateOnly,
                qtyIn: 0,
                qtyOut: 0,
                purchaseIn: 0,
                transferIn: 0,
                salesOut: 0,
                transferOut: 0,
                otherOut: 0
            };
            dPrev.qtyIn = roundQty(dPrev.qtyIn + qtyIn);
            dPrev.qtyOut = roundQty(dPrev.qtyOut + qtyOut);
            if (kind === "purchase_in") dPrev.purchaseIn = roundQty(dPrev.purchaseIn + qtyIn);
            else if (kind === "transfer_in") dPrev.transferIn = roundQty(dPrev.transferIn + qtyIn);
            if (kind === "sale_out") dPrev.salesOut = roundQty(dPrev.salesOut + qtyOut);
            else if (kind === "transfer_out") dPrev.transferOut = roundQty(dPrev.transferOut + qtyOut);
            else if (qtyOut > 0) dPrev.otherOut = roundQty(dPrev.otherOut + qtyOut);
            dailyMap.set(dateOnly, dPrev);
        });

        // Walk backwards from currentStock so every movement shows accurate balanceAfter
        let runningBalance = currentStock;
        for (let i = entries.length - 1; i >= 0; i--) {
            entries[i].balanceAfter = roundQty(runningBalance);
            runningBalance = roundQty(runningBalance - entries[i].qtyIn + entries[i].qtyOut);
        }

        const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
        let maxSingleDayOut = 0;
        let maxSingleDayDate = null;
        let maxSingleDaySales = 0;
        let maxSingleDaySalesDate = null;
        let activeOutDays = 0;
        dailySeries.forEach(d => {
            const effSale = d.salesOut || 0;
            if (effSale > 0) {
                activeOutDays++;
                if (effSale > maxSingleDaySales) {
                    maxSingleDaySales = effSale;
                    maxSingleDaySalesDate = d.date;
                }
            } else if (d.qtyOut > 0 && totalSalesOut === 0) {
                activeOutDays++;
            }
            if (d.qtyOut > maxSingleDayOut) {
                maxSingleDayOut = d.qtyOut;
                maxSingleDayDate = d.date;
            }
        });

        let costPrice = 0;
        for (const cf of prodMeta.costFields) {
            if (productRow[cf] !== undefined && productRow[cf] !== null && productRow[cf] !== false) {
                costPrice = Number(productRow[cf]) || 0;
                break;
            }
        }

        return {
            ok: true,
            card: {
                productId,
                productName: productRow.name || queryText,
                code: productRow.default_code || "",
                barcode: sanitizeBarcodeOrGtin(productRow.barcode) || "",
                category: Array.isArray(productRow.categ_id) ? productRow.categ_id[1] : "عام",
                branchName: branch.warehouseName || branch.configName || "الفرع",
                currentStock,
                salePrice: Number(productRow.lst_price) || 0,
                costPrice,
                createdDate: productRow.create_date ? parseOdooUtcDateToLocalStr(productRow.create_date) : null,
                daysBack,
                totalIn,
                totalOut,
                totalPurchaseIn,
                totalTransferIn,
                totalCustomerReturn,
                totalSalesOut,
                totalTransferOut,
                totalSupplierReturn,
                totalAdjIn,
                totalAdjOut,
                firstReceiptDate,
                lastReceiptDate,
                receiptCount: receiptDates.size,
                activeOutDays,
                maxSingleDayOut: totalSalesOut > 0 ? maxSingleDaySales : maxSingleDayOut,
                maxSingleDayDate: totalSalesOut > 0 ? maxSingleDaySalesDate : maxSingleDayDate,
                maxSingleDaySales,
                maxSingleDaySalesDate,
                entries: entries.slice().reverse(), // newest first for display
                dailySeries
            }
        };
    }

    async function openItemMovementAndSyncModal() {
        closeActiveModal();
        currentModalType = "movement";

        const [settingsRes, cachedSnapRes] = await Promise.all([
            sendBgMessage("GET_SETTINGS"),
            sendBgMessage("GET_ANALYTICS_SNAPSHOT", { metaOnly: false })
        ]);
        const dataSoluUrl = (settingsRes && settingsRes.settings && settingsRes.settings.dataSoluAppUrl) || "https://data.ahesolu.com";
        let currentSnap = (cachedSnapRes && cachedSnapRes.snapshot) || null;
        let currentCard = null;
        let activeTab = "sync";

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">📈 حركة الأصناف باليوم ومزامنة DataSolu</h2>
                        <p class="pfs-pos-subtitle">سحب المبيعات اليومية والمخزون وتواريخ الدخول + التمييز بين السحب المنتظم والدفعات الكبيرة + كارت حركة صنف معين</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsMoveDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-tab-bar" style="margin-bottom:12px;">
                    <button type="button" class="pfs-tab-btn active" data-tab="sync">🔄 مزامنة DataSolu</button>
                    <button type="button" class="pfs-tab-btn" data-tab="daily">📅 حركة الأصناف باليوم</button>
                    <button type="button" class="pfs-tab-btn" data-tab="card">🔍 حركة صنف معين</button>
                </div>

                <!-- TAB 1: SYNC -->
                <div id="pfsMoveTabSync">
                    <div class="pfs-pos-field-row" style="margin-bottom:10px;">
                        <div class="pfs-pos-field">
                            <label>فترة سحب حركة الأصناف والمبيعات</label>
                            <select class="pfs-select" id="pfsSyncPeriodSelect">
                                <option value="30">آخر 30 يوم</option>
                                <option value="60">آخر 60 يوم</option>
                                <option value="90" selected>آخر 90 يوم (موصى به)</option>
                                <option value="180">آخر 180 يوم (6 أشهر)</option>
                                <option value="365">آخر 365 يوم (سنة)</option>
                            </select>
                        </div>
                        <div class="pfs-pos-field" style="display:flex;align-items:flex-end;gap:8px;">
                            <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsRunSyncBtn">🚀 سحب ومزامنة الآن</button>
                            <button type="button" class="pfs-pos-btn pfs-pos-btn-accent" id="pfsOpenDataSoluFromModal">📊 فتح DataSolu</button>
                        </div>
                    </div>
                    <div id="pfsSyncStatusTxt" style="font-size:12.5px;color:#cbd5e1;margin-bottom:6px;">جاهز للمزامنة مع DataSolu عبر السيرفر المحلي (8080).</div>
                    <div class="pfs-progress-wrap"><div class="pfs-progress-bar" id="pfsSyncProgressBar"></div></div>
                    <div id="pfsSyncSummaryCards" style="margin-top:12px;"></div>
                </div>

                <!-- TAB 2: DAILY ITEM MOVEMENT OVERVIEW -->
                <div id="pfsMoveTabDaily" style="display:none;">
                    <div class="pfs-pos-field-row" style="margin-bottom:10px;">
                        <div class="pfs-pos-field">
                            <label>فلترة النمط / الحالة</label>
                            <select class="pfs-select" id="pfsDailyPatternFilter">
                                <option value="all">كل الأصناف</option>
                                <option value="regular">📅 سحب منتظم</option>
                                <option value="bulk_spike">⚡ خرج كمية كبيرة مرة واحدة</option>
                                <option value="new_recent">🆕 أصناف جديدة / واصلة قريب (آخر 30 يوم)</option>
                                <option value="stale_onetime">🕰️ لم تدخل منذ >120 يوم أو اشتريت مرة</option>
                            </select>
                        </div>
                        <div class="pfs-pos-field">
                            <label>بحث بالاسم / الباركود</label>
                            <input type="text" id="pfsDailySearchInput" placeholder="اكتب اسم الصنف...">
                        </div>
                    </div>
                    <div class="pfs-table-preview" style="max-height:300px;">
                        <table>
                            <thead>
                                <tr>
                                    <th>الصنف</th><th>الرصيد</th><th>المباع</th><th>أيام البيع</th><th>أعلى يوم</th><th>النمط</th><th>آخر دخول</th><th>كارت</th>
                                </tr>
                            </thead>
                            <tbody id="pfsDailyMoveBody"></tbody>
                        </table>
                    </div>
                    <div class="pfs-pos-actions" style="margin-top:10px;">
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsExportDailyMoveXls">📥 تصدير حركة الأصناف باليوم (Excel)</button>
                    </div>
                </div>

                <!-- TAB 3: SINGLE ITEM CARD -->
                <div id="pfsMoveTabCard" style="display:none;">
                    <div class="pfs-pos-field-row" style="margin-bottom:10px;">
                        <div class="pfs-pos-field" style="flex:2;">
                            <label>ابحث باسم الصنف أو امسح الباركود</label>
                            <input type="text" id="pfsCardSearchInput" placeholder="مثال: Panadol أو باركود الصنف...">
                        </div>
                        <div class="pfs-pos-field">
                            <label>الفترة</label>
                            <select class="pfs-select" id="pfsCardDaysSelect">
                                <option value="90">90 يوم</option>
                                <option value="180" selected>180 يوم</option>
                                <option value="365">365 يوم</option>
                                <option value="0">كل الحركات</option>
                            </select>
                        </div>
                        <div class="pfs-pos-field" style="display:flex;align-items:flex-end;">
                            <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsCardFetchBtn">🔍 جلب الحركة</button>
                        </div>
                    </div>
                    <div id="pfsCardMetaBox" style="font-size:12.5px;color:#cbd5e1;margin-bottom:8px;">أدخل اسم الصنف أو الباركود لعرض كارت الحركة التفصيلي.</div>
                    <div class="pfs-table-preview" id="pfsCardTableWrap" style="display:none;max-height:290px;">
                        <table>
                            <thead>
                                <tr><th>التاريخ</th><th>النوع</th><th>المرجع</th><th>الجهة</th><th>وارد (+)</th><th>صادر (-)</th><th>الرصيد</th></tr>
                            </thead>
                            <tbody id="pfsCardBody"></tbody>
                        </table>
                    </div>
                    <div class="pfs-pos-actions" style="margin-top:10px;">
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsExportCardXls" disabled>📥 تصدير كارت الصنف (Excel)</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const dismiss = () => closeActiveModal();
        overlay.querySelector("#pfsMoveDismiss").addEventListener("click", dismiss);
        overlay.querySelector("#pfsOpenDataSoluFromModal").addEventListener("click", () => {
            window.open(dataSoluUrl, "_blank");
        });

        const tabBtns = overlay.querySelectorAll(".pfs-tab-btn");
        const tabPanels = {
            sync: overlay.querySelector("#pfsMoveTabSync"),
            daily: overlay.querySelector("#pfsMoveTabDaily"),
            card: overlay.querySelector("#pfsMoveTabCard")
        };
        const switchTab = (nextTab) => {
            activeTab = nextTab;
            tabBtns.forEach(b => b.classList.toggle("active", b.getAttribute("data-tab") === nextTab));
            Object.keys(tabPanels).forEach(k => {
                tabPanels[k].style.display = k === nextTab ? "block" : "none";
            });
            if (nextTab === "daily") renderDailyMoveTable();
        };
        tabBtns.forEach(b => b.addEventListener("click", () => switchTab(b.getAttribute("data-tab"))));

        function analyzeSnapshotPreview(snap) {
            if (!snap || !Array.isArray(snap.products)) return [];
            const prodMap = new Map(snap.products.map(p => [p.id, p]));
            const byProd = new Map();
            (snap.dailyItemSales || []).forEach(s => {
                if (!byProd.has(s.p)) byProd.set(s.p, []);
                byProd.get(s.p).push(s);
            });
            const today = getLocalDateStr();
            const daysDiff = (d1, d2) => Math.max(0, Math.round((new Date(`${d2}T12:00:00`) - new Date(`${d1}T12:00:00`)) / 86400000));

            return snap.products.map(p => {
                const days = byProd.get(p.id) || [];
                const sold = days.reduce((a, x) => a + (Number(x.q) || 0), 0);
                let maxQ = 0;
                let maxD = "";
                let activeDays = 0;
                days.forEach(x => {
                    if (x.q > 0) {
                        activeDays++;
                        if (x.q > maxQ) { maxQ = x.q; maxD = x.d; }
                    }
                });
                const maxShare = sold > 0 ? (maxQ / sold) * 100 : 0;
                let pattern = "no_sales";
                if (sold > 0) {
                    if (sold >= 2 && (maxShare >= 60 || (activeDays <= 2 && maxQ >= 4 && maxShare >= 50))) pattern = "bulk_spike";
                    else if (activeDays >= 3 && maxShare < 55) pattern = "regular";
                    else pattern = "sporadic";
                }
                const firstD = p.firstReceiptDate || p.createdDate;
                const isNew = Boolean((firstD && daysDiff(firstD, today) <= 30) || (p.lastReceiptDate && daysDiff(p.lastReceiptDate, today) <= 30));
                const isStale = Boolean((p.lastReceiptDate && daysDiff(p.lastReceiptDate, today) >= 120) || (p.receiptCount === 1 && !isNew));
                return { ...p, sold, activeDays, maxQ, maxD, maxShare: Math.round(maxShare), pattern, isNew, isStale };
            }).sort((a, b) => b.sold - a.sold);
        }

        function renderSyncSummary() {
            const box = overlay.querySelector("#pfsSyncSummaryCards");
            if (!currentSnap || !Array.isArray(currentSnap.products)) {
                box.innerHTML = `<div class="pfs-pos-card" style="padding:10px;background:#0f172a;border-radius:10px;color:#94a3b8;">لم يتم سحب لقطة تحليلية بعد. اضغط «سحب ومزامنة الآن».</div>`;
                return;
            }
            const analyzed = analyzeSnapshotPreview(currentSnap);
            const regCnt = analyzed.filter(x => x.pattern === "regular").length;
            const bulkCnt = analyzed.filter(x => x.pattern === "bulk_spike").length;
            const newCnt = analyzed.filter(x => x.isNew).length;
            const staleCnt = analyzed.filter(x => x.isStale).length;
            const dt = currentSnap.syncedAt ? new Date(currentSnap.syncedAt).toLocaleString("ar-EG") : "";
            box.innerHTML = `
                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ok">🏥 الفرع: ${escapeHtml(currentSnap.branchName || (currentSnap.branch && currentSnap.branch.name) || "")}</span>
                    <span class="pfs-pos-badge">📦 الأصناف: ${currentSnap.products.length}</span>
                    <span class="pfs-pos-badge">📅 سطور يومية: ${(currentSnap.dailyItemSales || []).length}</span>
                    <span class="pfs-pos-badge ok">📅 منتظم: ${regCnt}</span>
                    <span class="pfs-pos-badge warn">⚡ دفعة كبيرة: ${bulkCnt}</span>
                    <span class="pfs-pos-badge ok">🆕 جديد/واصل قريب: ${newCnt}</span>
                    <span class="pfs-pos-badge">🕰️ لم يدخل/مرة واحدة: ${staleCnt}</span>
                </div>
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px;">آخر مزامنة: ${escapeHtml(dt)} (${currentSnap.startDate || ""} ← ${currentSnap.endDate || ""})</div>
            `;
        }

        function renderDailyMoveTable() {
            const tbody = overlay.querySelector("#pfsDailyMoveBody");
            const filterVal = overlay.querySelector("#pfsDailyPatternFilter").value;
            const q = overlay.querySelector("#pfsDailySearchInput").value.trim().toLowerCase();
            let list = analyzeSnapshotPreview(currentSnap);
            if (filterVal === "regular") list = list.filter(x => x.pattern === "regular");
            else if (filterVal === "bulk_spike") list = list.filter(x => x.pattern === "bulk_spike");
            else if (filterVal === "new_recent") list = list.filter(x => x.isNew);
            else if (filterVal === "stale_onetime") list = list.filter(x => x.isStale);
            if (q) list = list.filter(x => (x.name || "").toLowerCase().includes(q) || (x.barcode || "").includes(q));

            if (list.length === 0) {
                tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#94a3b8;">لا توجد أصناف مطابقة — اضغط «سحب ومزامنة الآن» أولاً.</td></tr>`;
                return;
            }
            tbody.innerHTML = list.slice(0, 120).map(r => {
                const patLabel = r.pattern === "regular"
                    ? "📅 منتظم"
                    : r.pattern === "bulk_spike"
                    ? `⚡ دفعة (${r.maxShare}%)`
                    : r.pattern === "sporadic" ? "متقطع" : "بلا بيع";
                return `
                    <tr>
                        <td>${escapeHtml(r.name)}${r.isNew ? " 🆕" : ""}</td>
                        <td>${r.onHand}</td>
                        <td>${r.sold}</td>
                        <td>${r.activeDays}</td>
                        <td>${r.maxQ > 0 ? `${r.maxQ} (${r.maxD})` : "-"}</td>
                        <td>${patLabel}</td>
                        <td>${escapeHtml(r.lastReceiptDate || "-")}</td>
                        <td><button type="button" class="pfs-pos-btn-mini pfs-open-card-row" data-pid="${r.id}" data-pname="${escapeHtml(r.name)}">كارت</button></td>
                    </tr>
                `;
            }).join("");

            tbody.querySelectorAll(".pfs-open-card-row").forEach(btn => {
                btn.addEventListener("click", () => {
                    const pid = Number(btn.getAttribute("data-pid"));
                    const pname = btn.getAttribute("data-pname");
                    overlay.querySelector("#pfsCardSearchInput").value = pname;
                    switchTab("card");
                    loadCard({ productId: pid, productName: pname });
                });
            });
        }

        async function loadCard(params) {
            const metaBox = overlay.querySelector("#pfsCardMetaBox");
            const tblWrap = overlay.querySelector("#pfsCardTableWrap");
            const tbody = overlay.querySelector("#pfsCardBody");
            const expBtn = overlay.querySelector("#pfsExportCardXls");
            metaBox.textContent = "جاري جلب حركات الصنف من جوليب...";
            tblWrap.style.display = "none";
            expBtn.disabled = true;

            const daysBack = Number(overlay.querySelector("#pfsCardDaysSelect").value) || 0;
            const res = await fetchSingleItemMovementCard({ ...params, daysBack });
            if (!res || !res.ok || !res.card) {
                metaBox.textContent = (res && res.error) || "تعذّر جلب حركة الصنف.";
                return;
            }
            currentCard = res.card;
            const salesOutDisp = currentCard.totalSalesOut !== undefined ? currentCard.totalSalesOut : currentCard.totalOut;
            const transOutDisp = currentCard.totalTransferOut || 0;
            const purchInDisp = currentCard.totalPurchaseIn !== undefined ? currentCard.totalPurchaseIn : currentCard.totalIn;
            const transInDisp = currentCard.totalTransferIn || 0;
            metaBox.innerHTML = `
                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ok">💊 ${escapeHtml(currentCard.productName)}</span>
                    <span class="pfs-pos-badge">الرصيد الحالي: ${currentCard.currentStock}</span>
                    <span class="pfs-pos-badge ok">🧾 توريد/شراء (+): ${purchInDisp}</span>
                    ${transInDisp > 0 ? `<span class="pfs-pos-badge" style="border-color:#38bdf8;color:#7dd3fc;">📦 تحويل وارد (+): ${transInDisp}</span>` : ""}
                    <span class="pfs-pos-badge warn">🛒 مبيعات (-): ${salesOutDisp}</span>
                    ${transOutDisp > 0 ? `<span class="pfs-pos-badge" style="border-color:#a855f7;background:rgba(139,92,246,0.2);color:#e9d5ff;">🚚 تحويل صادر لمخزن (-): ${transOutDisp}</span>` : ""}
                    <span class="pfs-pos-badge">أول توريد: ${escapeHtml(currentCard.firstReceiptDate || "-")}</span>
                    <span class="pfs-pos-badge">آخر توريد: ${escapeHtml(currentCard.lastReceiptDate || "-")}</span>
                    <span class="pfs-pos-badge">أعلى سحب بيوم: ${currentCard.maxSingleDayOut} (${escapeHtml(currentCard.maxSingleDayDate || "-")})</span>
                </div>
            `;
            tblWrap.style.display = "block";
            expBtn.disabled = currentCard.entries.length === 0;
            tbody.innerHTML = currentCard.entries.slice(0, 200).map(e => {
                const isTransferOut = e.kind === "transfer_out";
                const isTransferIn = e.kind === "transfer_in";
                const rowBg = isTransferOut
                    ? "background:rgba(139,92,246,0.16);border-inline-start:3px solid #a855f7;"
                    : isTransferIn
                    ? "background:rgba(14,165,233,0.14);border-inline-start:3px solid #38bdf8;"
                    : "";
                const badgeColor = isTransferOut
                    ? "color:#e9d5ff;font-weight:800;"
                    : isTransferIn
                    ? "color:#7dd3fc;font-weight:800;"
                    : e.kind === "sale_out"
                    ? "color:#fcd34d;font-weight:700;"
                    : e.kind === "purchase_in"
                    ? "color:#6ee7b7;font-weight:700;"
                    : "color:#cbd5e1;";
                const outColor = isTransferOut ? "#c084fc" : "#fbbf24";
                const inColor = isTransferIn ? "#38bdf8" : "#34d399";
                return `
                <tr style="${rowBg}">
                    <td style="direction:ltr;">${escapeHtml(e.dateTime || e.date)}</td>
                    <td style="${badgeColor}">${isTransferOut ? "🚚 " : isTransferIn ? "📦 " : e.kind === "sale_out" ? "🛒 " : e.kind === "purchase_in" ? "🧾 " : ""}${escapeHtml(e.kindLabel)}</td>
                    <td>${escapeHtml(e.reference || "-")}</td>
                    <td>${escapeHtml(e.counterparty || "-")}</td>
                    <td style="color:${inColor};font-weight:700;">${e.qtyIn > 0 ? `+${e.qtyIn}` : "-"}</td>
                    <td style="color:${outColor};font-weight:700;">${e.qtyOut > 0 ? `-${e.qtyOut}` : "-"}</td>
                    <td><strong>${e.balanceAfter}</strong></td>
                </tr>
                `;
            }).join("");
        }

        overlay.querySelector("#pfsRunSyncBtn").addEventListener("click", async () => {
            const btn = overlay.querySelector("#pfsRunSyncBtn");
            const statusTxt = overlay.querySelector("#pfsSyncStatusTxt");
            const bar = overlay.querySelector("#pfsSyncProgressBar");
            const periodDays = Number(overlay.querySelector("#pfsSyncPeriodSelect").value) || 90;
            btn.disabled = true;
            try {
                const res = await fetchBranchAnalyticsSnapshot({
                    periodDays,
                    onProgress: (pct, msg) => {
                        bar.style.width = `${pct}%`;
                        statusTxt.textContent = msg;
                    }
                });
                if (res && res.snapshot) {
                    currentSnap = res.snapshot;
                    renderSyncSummary();
                    showToast("✅ تمت مزامنة حركة الأصناف والمبيعات مع DataSolu");
                }
            } catch (err) {
                statusTxt.textContent = `حدث خطأ: ${err.message}`;
            } finally {
                btn.disabled = false;
            }
        });

        overlay.querySelector("#pfsDailyPatternFilter").addEventListener("change", renderDailyMoveTable);
        overlay.querySelector("#pfsDailySearchInput").addEventListener("input", renderDailyMoveTable);
        overlay.querySelector("#pfsExportDailyMoveXls").addEventListener("click", () => {
            if (!currentSnap) return;
            const analyzed = analyzeSnapshotPreview(currentSnap);
            const headers = ["الصنف", "الكود", "الباركود", "القسم", "الرصيد", "المباع", "أيام البيع", "أعلى يوم", "تاريخ أعلى يوم", "نسبة أعلى يوم %", "النمط", "أول دخول", "آخر دخول", "عدد التوريدات"];
            const rows = analyzed.map(r => [
                { type: "String", val: r.name || "" },
                { type: "String", val: r.code || "", styleId: "txt" },
                { type: "String", val: r.barcode || "", styleId: "txt" },
                { type: "String", val: r.category || "" },
                { type: "Number", val: r.onHand || 0 },
                { type: "Number", val: r.sold || 0 },
                { type: "Number", val: r.activeDays || 0 },
                { type: "Number", val: r.maxQ || 0 },
                { type: "String", val: r.maxD || "" },
                { type: "Number", val: r.maxShare || 0 },
                { type: "String", val: r.pattern },
                { type: "String", val: r.firstReceiptDate || "" },
                { type: "String", val: r.lastReceiptDate || "" },
                { type: "Number", val: r.receiptCount || 0 }
            ]);
            downloadExcelSpreadsheetXml([{ name: "Daily_Item_Movement", headers, rows }], `Juleb_Item_Movement_${getLocalDateStr()}.xls`);
            showToast("📥 تم تصدير حركة الأصناف باليوم");
        });

        overlay.querySelector("#pfsCardFetchBtn").addEventListener("click", () => {
            const val = overlay.querySelector("#pfsCardSearchInput").value.trim();
            if (!val) return;
            const isCode = /^\d{6,14}$/.test(val);
            loadCard(isCode ? { barcode: val } : { productName: val });
        });
        overlay.querySelector("#pfsCardSearchInput").addEventListener("keydown", (e) => {
            if (e.key === "Enter") overlay.querySelector("#pfsCardFetchBtn").click();
        });
        overlay.querySelector("#pfsExportCardXls").addEventListener("click", () => {
            if (!currentCard) return;
            const headers = ["التاريخ والوقت", "نوع الحركة", "المرجع", "الجهة", "وارد (+)", "صادر (-)", "الرصيد بعد الحركة"];
            const rows = currentCard.entries.map(e => [
                { type: "String", val: e.dateTime || e.date },
                { type: "String", val: e.kindLabel },
                { type: "String", val: e.reference || "" },
                { type: "String", val: e.counterparty || "" },
                { type: "Number", val: e.qtyIn || 0 },
                { type: "Number", val: e.qtyOut || 0 },
                { type: "Number", val: e.balanceAfter || 0 }
            ]);
            downloadExcelSpreadsheetXml([{ name: "Item_Movement_Card", headers, rows }], `Item_Card_${(currentCard.productName || "Item").replace(/[^\w\u0600-\u06FF]+/g, "_").slice(0, 30)}.xls`);
        });

        renderSyncSummary();
    }

    // -------------------------------------------------------------
    // CASH OPENING / CLOSING MODALS
    // -------------------------------------------------------------
    function buildDenomGridHtml(currencySymbol) {
        const rowsHtml = DENOMS.map(d => `
            <div class="pfs-pos-denom-row">
                <span class="pfs-pos-denom-label">${d} ${escapeHtml(currencySymbol)}</span>
                <input type="number" min="0" step="1" class="pfs-pos-denom-input" data-denom="${d}" placeholder="0">
                <span class="pfs-pos-denom-sub" data-sub="${d}">0.00</span>
            </div>
        `).join("");

        return `
            <div class="pfs-pos-denom-box">
                <div class="pfs-pos-denom-head">
                    <span class="pfs-pos-denom-title">عدّاد فئات النقود بالدرج</span>
                    <button type="button" class="pfs-pos-btn-mini" id="pfsClearDenomsBtn">تصفير الكل</button>
                </div>
                <div class="pfs-pos-denom-grid">
                    ${rowsHtml}
                    <div class="pfs-pos-denom-row coins-row">
                        <span class="pfs-pos-denom-label">فكة (${escapeHtml(currencySymbol)})</span>
                        <input type="number" min="0" step="0.25" class="pfs-pos-denom-input" id="pfsCoinsInput" placeholder="اكتب إجمالي الفكة (جنيه / كسور)">
                        <span class="pfs-pos-denom-sub" id="pfsCoinsSub">0.00</span>
                    </div>
                </div>
                <div class="pfs-pos-total-bar">
                    <span>إجمالي الكاش المعدود بالدرج:</span>
                    <span class="pfs-pos-total-num" id="pfsDenomGrandTotal">0.00 ${escapeHtml(currencySymbol)}</span>
                </div>
            </div>
        `;
    }

    function bindDenomInputs(container, currencySymbol, onTotalChanged) {
        const inputs = container.querySelectorAll(".pfs-pos-denom-input[data-denom]");
        const coinsInput = container.querySelector("#pfsCoinsInput");
        const coinsSub = container.querySelector("#pfsCoinsSub");
        const totalEl = container.querySelector("#pfsDenomGrandTotal");
        const clearBtn = container.querySelector("#pfsClearDenomsBtn");

        const readDenomsAndTotal = () => {
            let total = 0;
            const breakdown = {};
            inputs.forEach(inp => {
                const denom = Number(inp.getAttribute("data-denom"));
                const count = Math.max(0, Number(inp.value) || 0);
                const sub = count * denom;
                total += sub;
                breakdown[String(denom)] = count;
                const subEl = container.querySelector(`[data-sub="${denom}"]`);
                if (subEl) subEl.textContent = formatMoney(sub);
            });
            const coinsVal = Math.max(0, Number(coinsInput ? coinsInput.value : 0) || 0);
            total += coinsVal;
            breakdown.coins = coinsVal;
            if (coinsSub) coinsSub.textContent = formatMoney(coinsVal);
            if (totalEl) totalEl.textContent = `${formatMoney(total)} ${currencySymbol}`;
            return { total, breakdown };
        };

        const handleInput = () => {
            const res = readDenomsAndTotal();
            if (onTotalChanged) onTotalChanged(res);
        };

        inputs.forEach(inp => inp.addEventListener("input", handleInput));
        if (coinsInput) coinsInput.addEventListener("input", handleInput);
        if (clearBtn) {
            clearBtn.addEventListener("click", () => {
                inputs.forEach(inp => { inp.value = ""; });
                if (coinsInput) coinsInput.value = "";
                handleInput();
            });
        }

        return readDenomsAndTotal;
    }

    function closeActiveModal() {
        const overlay = document.getElementById("pfs-pos-overlay");
        if (overlay) overlay.remove();
        currentModalType = null;
    }

    function isOpeningRecordedForCurrentSession(activeSession, sessionInfo) {
        if (!activeSession) return false;
        if (sessionInfo && sessionInfo.sessionId && activeSession.posSessionId) {
            return Number(activeSession.posSessionId) === Number(sessionInfo.sessionId);
        }
        const today = getLocalDateStr();
        if (sessionInfo && sessionInfo.configId && activeSession.configId) {
            return String(activeSession.configId) === String(sessionInfo.configId) && activeSession.date === today;
        }
        return activeSession.date === today;
    }

    function renderLockedStatusModal({ title, subtitle, lines, depositUrl, showGoToClose }) {
        closeActiveModal();
        currentModalType = "locked";
        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">${escapeHtml(title)}</h2>
                        <p class="pfs-pos-subtitle">${escapeHtml(subtitle)}</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>
                <div class="pfs-lock-notice-box">
                    ${lines.map(l => `<div>${l}</div>`).join("")}
                </div>
                <div class="pfs-pos-actions">
                    ${showGoToClose ? `<button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsLockGoCloseBtn">🔒 الانتقال لعدّ الغلق</button>` : ""}
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsLockOpenDepositBtn">🌐 فتح برنامج الصيدلية (للحذف أو تغيير الإعدادات)</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsLockDismissBtn">إغلاق</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsLockDismissBtn").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsLockOpenDepositBtn").addEventListener("click", () => {
            window.open(depositUrl || "https://deposit-rust-three.vercel.app/", "_blank");
        });
        const goCloseBtn = overlay.querySelector("#pfsLockGoCloseBtn");
        if (goCloseBtn) {
            goCloseBtn.addEventListener("click", () => {
                closeActiveModal();
                openClosingModal(null);
            });
        }
    }

    async function openOpeningModal(force = false) {
        if (extSettings.extensionEnabled === false) return;
        if (currentModalType === "opening" || currentModalType === "closing") return;
        const [ctx, sessionInfo, printerStatus] = await Promise.all([
            sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() }),
            resolveActiveOdooSessionInfo(),
            sendBgMessage("GET_PRINTER_STATUS")
        ]);
        const lockMode = ctx.posLockMode || "daily";
        const activeOpening = ctx.activeOpening || ctx.activeSession || null;
        const todayClosing = ctx.todayClosingRecon || null;

        renderFloatingToolbar({
            serverOnline: Boolean(ctx.serverOnline),
            printerOnline: Boolean(printerStatus && printerStatus.printerOnline),
            activeSession: ctx.activeSession || null,
            activeOpening,
            todayClosingRecon: todayClosing,
            posLockMode: lockMode,
            autoPromptClose: ctx.autoPromptClose !== false,
            currencySymbol: ctx.currencySymbol || "ج.م"
        });

        const currency = ctx.currencySymbol || "ج.م";

        if (lockMode !== "unlimited" && activeOpening) {
            if (!force) return;
            renderLockedStatusModal({
                title: "🔒 تم تسجيل عدّ الفتح مسبقاً",
                subtitle: "نظام القفل يمنع إعادة عدّ الفتح قبل إتمام الغلق",
                lines: [
                    `• <strong>تاريخ ووقت الفتح:</strong> ${escapeHtml(activeOpening.date || "")} ${escapeHtml(activeOpening.time || "")}`,
                    `• <strong>المبلغ المعدود:</strong> ${formatMoney(activeOpening.openingCash)} ${escapeHtml(currency)} (المتوقع: ${formatMoney(activeOpening.expectedCash !== undefined ? activeOpening.expectedCash : ctx.prevShiftCash)} ${escapeHtml(currency)})`,
                    `• <strong>المسؤول:</strong> ${escapeHtml(activeOpening.cashierName || "كاشير جوليب")}`,
                    `• إذا أخطأت في العدّ، افتح برنامج الصيدلية واحذف مطابقة الفتح من تبويب «تسوية الكاش» وسيُفتح العدّ فوراً.`
                ],
                depositUrl: ctx.depositAppUrl,
                showGoToClose: true
            });
            return;
        }

        if (lockMode === "daily" && todayClosing && todayClosing.date === getLocalDateStr()) {
            if (!force) return;
            renderLockedStatusModal({
                title: "🔒 تم إغلاق وتسوية اليوم مسبقاً",
                subtitle: "وضع «مرة واحدة يومياً» مفعّل حالياً في الإعدادات",
                lines: [
                    `• <strong>غلق اليوم المسجّل:</strong> الساعة ${escapeHtml(todayClosing.time || "")} — كاش السيستم ${formatMoney(todayClosing.systemCash)} ${escapeHtml(currency)}`,
                    `• لا يتم فتح عدّاد جديد في نفس اليوم بعد تسجيل الغلق.`,
                    `• يمكنك تغيير الوضع إلى «مرة واحدة لكل وردية» أو «مرن» من الإعدادات إذا أردت فتح وردية ثانية في نفس اليوم.`
                ],
                depositUrl: ctx.depositAppUrl,
                showGoToClose: false
            });
            return;
        }

        if (!force && !ctx.autoPromptOpen) return;
        const promptKey = `${sessionInfo.sessionId || sessionInfo.configId || "pos"}:${getLocalDateStr()}`;
        if (!force && (promptedOpenKeys.has(promptKey) || isOpeningRecordedForCurrentSession(ctx.activeSession, sessionInfo))) {
            return;
        }
        promptedOpenKeys.add(promptKey);

        closeActiveModal();
        currentModalType = "opening";

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">عدّ الكاش الافتتاحي — فتح نقطة البيع (جوليب)</h2>
                        <p class="pfs-pos-subtitle">${escapeHtml(ctx.pharmacyName || "")} • تُحفظ المطابقة في البرنامج بالتاريخ والوقت مع إمكانية حذفها</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${ctx.serverOnline ? "ok" : "err"}">${ctx.serverOnline ? "🟢 السيرفر الموحّد متصل" : "🔴 السيرفر غير متصل (سيُحفظ مؤقتاً)"}</span>
                    ${sessionInfo.sessionName ? `<span class="pfs-pos-badge">جلسة: ${escapeHtml(sessionInfo.sessionName)}</span>` : ""}
                    ${sessionInfo.cashierName ? `<span class="pfs-pos-badge">الكاشير: ${escapeHtml(sessionInfo.cashierName)}</span>` : ""}
                </div>

                <div class="pfs-pos-info-grid">
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">رصيد الدرج المتوقع من النظام (deposit)</div>
                        <div class="pfs-pos-stat-val">${formatMoney(ctx.prevShiftCash)} ${escapeHtml(currency)}</div>
                    </div>
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">تاريخ ووقت الفتح</div>
                        <div class="pfs-pos-stat-val">${getLocalDateStr()} ${getLocalTimeStr()}</div>
                    </div>
                </div>

                ${buildDenomGridHtml(currency)}

                <div class="pfs-pos-preview-box" id="pfsOpenLivePreview"></div>

                <div class="pfs-pos-field-row">
                    <div class="pfs-pos-field">
                        <label>ملاحظات فتح الوردية (اختياري)</label>
                        <input type="text" class="pfs-pos-input" id="pfsOpenNotes" placeholder="مثال: بداية وردية الصباح / فكة من الخزنة...">
                    </div>
                </div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsSaveOpenBtn">✅ تأكيد وحفظ كاش البداية</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsSkipOpenBtn">تخطي الآن</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);
        const openPreview = overlay.querySelector("#pfsOpenLivePreview");
        const updateOpenPreview = (totalVal) => {
            const expected = Number(ctx.prevShiftCash || 0);
            const diff = Number(totalVal || 0) - expected;
            let statusTxt = "متطابق";
            let statusColor = "#38bdf8";
            if (diff > 0.005) {
                statusTxt = `زيادة (+${formatMoney(diff)})`;
                statusColor = "#34d399";
            } else if (diff < -0.005) {
                statusTxt = `عجز (${formatMoney(diff)})`;
                statusColor = "#f87171";
            }
            openPreview.innerHTML = `
                <div class="pfs-pos-preview-line"><span>المتوقع في الدرج (deposit):</span><strong>${formatMoney(expected)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>المعدود عند الفتح:</span><strong style="color:#34d399;">${formatMoney(totalVal)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>مطابقة الفتح:</span><strong style="color:${statusColor};">${statusTxt}</strong></div>
            `;
        };
        const getDenomData = bindDenomInputs(overlay, currency, (res) => updateOpenPreview(res.total));
        updateOpenPreview(getDenomData().total);

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsSkipOpenBtn").addEventListener("click", closeActiveModal);
        let isSavingOpen = false;
        overlay.querySelector("#pfsSaveOpenBtn").addEventListener("click", async () => {
            if (isSavingOpen) return;
            isSavingOpen = true;
            const { total, breakdown } = getDenomData();
            const notes = (overlay.querySelector("#pfsOpenNotes").value || "").trim();
            const btn = overlay.querySelector("#pfsSaveOpenBtn");
            btn.disabled = true;
            btn.textContent = "جاري الحفظ...";

            const res = await sendBgMessage("SAVE_OPENING_COUNT", {
                posSessionId: sessionInfo.sessionId,
                posSessionName: sessionInfo.sessionName,
                configId: sessionInfo.configId,
                cashierName: sessionInfo.cashierName || "كاشير جوليب",
                date: getLocalDateStr(),
                time: getLocalTimeStr(),
                openingCash: total,
                denominations: breakdown,
                notes,
                sourceUrl: window.location.href
            });

            if (res.ok) {
                showToast(`✅ تم حفظ مطابقة الفتح: ${formatMoney(total)} ${currency}`);
            } else {
                showToast("تم الحفظ مؤقتاً بالمتصفح (تأكد من تشغيل السيرفر المحلي)", true);
            }
            const savedSess = res.session || ctx.activeSession;
            renderFloatingToolbar({ activeSession: savedSess, activeOpening: savedSess });
            closeActiveModal();
        });
    }

    async function openClosingModal() {
        if (currentModalType === "closing") return;
        closeActiveModal();
        currentModalType = "closing";

        const nowDate = getLocalDateStr();
        const nowTime = getLocalTimeStr();

        const ctx = await sendBgMessage("GET_POS_CONTEXT", { date: nowDate, time: nowTime });
        const lockMode = ctx.posLockMode || "daily";
        const activeOpening = ctx.activeOpening || ctx.activeSession || null;
        const todayClosing = ctx.todayClosingRecon || null;
        const currency = ctx.currencySymbol || "ج.م";

        renderFloatingToolbar({
            serverOnline: Boolean(ctx.serverOnline),
            activeSession: ctx.activeSession || null,
            activeOpening,
            todayClosingRecon: todayClosing,
            posLockMode: lockMode,
            currencySymbol: currency
        });

        if (lockMode === "daily" && todayClosing && todayClosing.date === nowDate) {
            renderLockedStatusModal({
                title: "🔒 تم تسجيل غلق اليوم مسبقاً",
                subtitle: "وضع «مرة واحدة يومياً» يمنع تكرار عدّ الغلق عند فتح/إغلاق نقطة البيع أكثر من مرة",
                lines: [
                    `• <strong>توقيت الغلق المسجّل:</strong> ${escapeHtml(todayClosing.date)} ${escapeHtml(todayClosing.time || "")}`,
                    `• <strong>كاش السيستم:</strong> ${formatMoney(todayClosing.systemCash)} ${escapeHtml(currency)} | <strong>إجمالي الدرج:</strong> ${formatMoney(todayClosing.closingCash || todayClosing.drawerCash)} ${escapeHtml(currency)} (${escapeHtml(todayClosing.status || "")})`,
                    `• إذا احتجت تعديلاً أو حذفه، افتح برنامج الصيدلية أو بدّل نظام القفل من الإعدادات.`
                ],
                depositUrl: ctx.depositAppUrl,
                showGoToClose: false
            });
            return;
        }

        let scopeMode = "branch";
        let sessionsBundle = await extractAllSessionsForClosing(ctx, scopeMode);
        let sessions = Array.isArray(sessionsBundle.sessions) ? sessionsBundle.sessions : [];

        if (lockMode === "shift" && !activeOpening && todayClosing && sessions.length > 0 && !sessions.some(s => s.defaultChecked)) {
            renderLockedStatusModal({
                title: "🔒 لا توجد جلسات جديدة غير مسوّاة",
                subtitle: "وضع «مرة واحدة لكل وردية» مفعّل — تم تسوية الجلسات السابقة بالفعل",
                lines: [
                    `• <strong>آخر غلق مسجّل:</strong> ${escapeHtml(todayClosing.date)} ${escapeHtml(todayClosing.time || "")}`,
                    `• افتح عدّ الفتح لوردية جديدة أو سجّل مبيعات في جلسة جديدة ثم أعد الغلق.`
                ],
                depositUrl: ctx.depositAppUrl,
                showGoToClose: false
            });
            return;
        }

        const fallbackSingle = sessionsBundle.fallbackSingle || null;
        const sessionInfo = (sessionsBundle.activeInfo) || (fallbackSingle && fallbackSingle.sessionInfo) || {};
        const activeOpenCash = activeOpening && activeOpening.openingCash !== undefined
            ? Number(activeOpening.openingCash)
            : null;
        let currentExtractionMethod = sessions.length > 0
            ? "odoo-all-sessions"
            : ((fallbackSingle && fallbackSingle.extractionMethod) || "manual");

        let selectedSessionIds = new Set(sessions.filter(s => s.defaultChecked).map(s => s.id));
        if (sessions.length > 0 && selectedSessionIds.size === 0) {
            const firstUnrec = sessions.find(s => !s.alreadyReconciled);
            if (firstUnrec) selectedSessionIds.add(firstUnrec.id);
        }

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">عدّ النقود وتسوية الكاش — غلق شامل لكل الجلسات</h2>
                        <p class="pfs-pos-subtitle">يجمع كاش كل الجلسات (المفتوحة والمغلقة غير المسوّاة) لجميع الموظفين لمطابقة الدرج بالكامل</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إلغاء">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${ctx.serverOnline ? "ok" : "err"}">${ctx.serverOnline ? "🟢 السيرفر الموحّد متصل" : "🔴 السيرفر مغلق (الحفظ يحتاج السيرفر)"}</span>
                    <span class="pfs-pos-badge ok" id="pfsExtractBadge">⚡ جاري التجميع...</span>
                    <span class="pfs-pos-badge">${escapeHtml(sessionsBundle.branchName || "الفرع")}</span>
                </div>

                <div class="pfs-sessions-box" id="pfsClosingSessionsBox">
                    <div class="pfs-sessions-head">
                        <span id="pfsSessionsSummaryTitle">📋 الجلسات المشمولة في التسوية (0)</span>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                            <select class="pfs-select" id="pfsCloseScopeSelect" style="width:auto;padding:3px 8px;font-size:11.5px;">
                                <option value="branch" selected>الفرع / المخزن الحالي</option>
                                <option value="all">كل نقاط البيع</option>
                            </select>
                            <button type="button" class="pfs-pos-btn-mini accent" id="pfsSelUnrecBtn">غير المسوّاة</button>
                            <button type="button" class="pfs-pos-btn-mini" id="pfsSelAllSessBtn">الكل</button>
                            <button type="button" class="pfs-pos-btn-mini" id="pfsSelNoneSessBtn">لا شيء</button>
                        </div>
                    </div>
                    <div class="pfs-sessions-checklist" id="pfsSessionsChecklist"></div>
                </div>

                <div class="pfs-pos-badges" id="pfsClosingBreakdownChips" style="margin-top:-4px;margin-bottom:12px;"></div>

                ${ctx.isMonthClosed ? `<div class="pfs-pos-error-box">⚠️ تنبيه: شهر (${nowDate.substring(0, 7)}) مقفّل في نظام الصيدلية المالي. لن يتم الحفظ إلا بعد فتح الشهر أو تغيير التاريخ.</div>` : ""}

                <div class="pfs-pos-info-grid">
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">رصيد الدرج السابق في deposit</div>
                        <div class="pfs-pos-stat-val">${formatMoney(ctx.prevShiftCash)} ${escapeHtml(currency)}</div>
                    </div>
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">كاش فتح الدرج (للعلم)</div>
                        <div class="pfs-pos-stat-val">${activeOpenCash !== null ? `${formatMoney(activeOpenCash)} ${escapeHtml(currency)}` : "غير مسجّل"}</div>
                    </div>
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">إيداعات / مصروفات الوردية</div>
                        <div class="pfs-pos-stat-val">${formatMoney((ctx.shiftDeposits || 0) + (ctx.shiftDrawerExpenses || 0))} ${escapeHtml(currency)}</div>
                    </div>
                </div>

                ${buildDenomGridHtml(currency)}

                <div class="pfs-pos-field-row">
                    <div class="pfs-pos-field">
                        <label>
                            <span>إجمالي كاش السيستم للجلسات المختارة (${escapeHtml(currency)})</span>
                            <button type="button" class="pfs-pos-btn-mini" id="pfsRetryExtractBtn">🔄 تحديث الجلسات</button>
                        </label>
                        <input type="number" step="0.01" min="0" class="pfs-pos-input" id="pfsSystemCashInput" value="" placeholder="0.00">
                    </div>
                    <div class="pfs-pos-field">
                        <label><span>ملاحظات التسوية (اختياري)</span></label>
                        <input type="text" class="pfs-pos-input" id="pfsCloseNotesInput" placeholder="أي ملاحظات حول العجز/الزيادة أو الجلسات...">
                    </div>
                </div>

                <div class="pfs-pos-preview-box" id="pfsLivePreviewBox"></div>
                <div class="pfs-pos-error-box" id="pfsCloseErrorBox" style="display:none;"></div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsSaveAndCloseBtn">
                        💾 حفظ التسوية في نظام الصيدلية
                    </button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsCancelCloseBtn">إلغاء</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const sysCashInput = overlay.querySelector("#pfsSystemCashInput");
        const previewBox = overlay.querySelector("#pfsLivePreviewBox");
        const errorBox = overlay.querySelector("#pfsCloseErrorBox");
        const extractBadge = overlay.querySelector("#pfsExtractBadge");
        const checklistEl = overlay.querySelector("#pfsSessionsChecklist");
        const summaryTitleEl = overlay.querySelector("#pfsSessionsSummaryTitle");
        const chipsEl = overlay.querySelector("#pfsClosingBreakdownChips");
        const scopeSelect = overlay.querySelector("#pfsCloseScopeSelect");

        let latestDenomData = { total: 0, breakdown: {} };
        const updateLivePreview = () => {
            const closingCash = latestDenomData.total;
            const systemCash = Number(sysCashInput.value) || 0;
            const prevDrawer = Number(ctx.prevShiftCash || 0);
            const shiftCash = closingCash - prevDrawer + Number(ctx.shiftDeposits || 0) + Number(ctx.shiftDrawerExpenses || 0);
            const diff = shiftCash - systemCash;
            let statusTxt = "متطابق";
            let statusColor = "#38bdf8";
            if (diff > 0.005) {
                statusTxt = `زيادة (+${formatMoney(diff)})`;
                statusColor = "#34d399";
            } else if (diff < -0.005) {
                statusTxt = `عجز (${formatMoney(diff)})`;
                statusColor = "#f87171";
            }

            previewBox.innerHTML = `
                <div class="pfs-pos-preview-line"><span>إجمالي اللي في الدرج الآن (سيطابق رصيد الدرج في deposit):</span><strong style="color:#34d399;">${formatMoney(closingCash)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>صافي كاش اليوم الفعلي (بعد طرح السابق ${formatMoney(prevDrawer)}):</span><strong>${formatMoney(shiftCash)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>مبيعات الكاش (السيستم):</span><strong>${formatMoney(systemCash)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>النتيجة:</span><strong style="color:${statusColor};">${statusTxt}</strong></div>
            `;
        };

        const recomputeSelectedTotals = (updateInputVal = true) => {
            if (sessions.length === 0 && fallbackSingle) {
                if (updateInputVal && fallbackSingle.cashSales !== null) {
                    sysCashInput.value = Number(fallbackSingle.cashSales).toFixed(2);
                }
                extractBadge.className = `pfs-pos-badge ${fallbackSingle.cashSales !== null ? "ok" : "warn"}`;
                extractBadge.textContent = fallbackSingle.cashSales !== null
                    ? `⚡ ${fallbackSingle.detail || "تم السحب"}`
                    : "⚠️ تعذّر السحب التلقائي — أدخل يدوياً";
                chipsEl.innerHTML = (fallbackSingle.paymentBreakdown || []).map(m =>
                    `<span class="pfs-pos-badge ${m.isCash ? "ok" : ""}">${escapeHtml(m.name)}: ${formatMoney(m.total)} ${escapeHtml(currency)}</span>`
                ).join("");
                updateLivePreview();
                return;
            }

            const chosen = sessions.filter(s => selectedSessionIds.has(s.id));
            let totalCash = 0;
            const combinedMethods = new Map();

            chosen.forEach(s => {
                totalCash += Number(s.cashTotal) || 0;
                (s.methods || []).forEach(m => {
                    if (!combinedMethods.has(m.name)) {
                        combinedMethods.set(m.name, { name: m.name, isCash: m.isCash, total: 0 });
                    }
                    combinedMethods.get(m.name).total += Number(m.total) || 0;
                });
            });

            if (updateInputVal) {
                sysCashInput.value = totalCash.toFixed(2);
            }
            summaryTitleEl.textContent = `📋 الجلسات المشمولة في التسوية (${chosen.length} من ${sessions.length}) — إجمالي الكاش: ${formatMoney(totalCash)} ${currency}`;
            extractBadge.className = "pfs-pos-badge ok";
            extractBadge.textContent = `⚡ تم تجميع ${chosen.length} جلسة (${chosen.map(c => c.cashierName).filter((v, i, a) => a.indexOf(v) === i).length} مستخدم)`;

            const methodArr = Array.from(combinedMethods.values());
            chipsEl.innerHTML = methodArr.map(m =>
                `<span class="pfs-pos-badge ${m.isCash ? "ok" : ""}">${escapeHtml(m.name)}: ${formatMoney(m.total)} ${escapeHtml(currency)}</span>`
            ).join("");
            updateLivePreview();
        };

        const renderSessionsChecklist = () => {
            if (sessions.length === 0) {
                checklistEl.innerHTML = `<div style="color:#94a3b8;font-size:12px;padding:6px;">لم يتم العثور على جلسات متعددة عبر RPC — يتم استخدام الجلسة النشطة.</div>`;
                recomputeSelectedTotals(true);
                return;
            }

            checklistEl.innerHTML = sessions.map(s => {
                const isChecked = selectedSessionIds.has(s.id);
                const stateBadge = s.alreadyReconciled
                    ? `<span class="pfs-pos-badge">✓ مُسوّاة سابقاً</span>`
                    : s.state === "closed"
                        ? `<span class="pfs-pos-badge warn">مغلقة</span>`
                        : `<span class="pfs-pos-badge ok">مفتوحة</span>`;
                return `
                    <label class="pfs-session-item ${isChecked ? "checked" : ""} ${s.alreadyReconciled ? "reconciled" : ""}">
                        <div class="pfs-session-main">
                            <input type="checkbox" class="pfs-sess-chk" data-sid="${s.id}" ${isChecked ? "checked" : ""}>
                            <div class="pfs-session-meta">
                                <div class="pfs-session-title">${escapeHtml(s.name)} — ${escapeHtml(s.cashierName)}</div>
                                <div class="pfs-session-sub">${escapeHtml(s.configName || "")} • ${escapeHtml(s.timeLabel || "")} • ${s.paymentCount} عملية</div>
                            </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;">
                            ${stateBadge}
                            <span class="pfs-session-amt">${formatMoney(s.cashTotal)} ${escapeHtml(currency)}</span>
                        </div>
                    </label>
                `;
            }).join("");

            checklistEl.querySelectorAll(".pfs-sess-chk").forEach(chk => {
                chk.addEventListener("change", () => {
                    const sid = Number(chk.getAttribute("data-sid"));
                    if (chk.checked) selectedSessionIds.add(sid);
                    else selectedSessionIds.delete(sid);
                    chk.closest(".pfs-session-item").classList.toggle("checked", chk.checked);
                    recomputeSelectedTotals(true);
                });
            });

            recomputeSelectedTotals(true);
        };

        const getDenomData = bindDenomInputs(overlay, currency, (res) => {
            latestDenomData = res;
            updateLivePreview();
        });
        latestDenomData = getDenomData();
        renderSessionsChecklist();

        sysCashInput.addEventListener("input", updateLivePreview);

        const reloadSessionsList = async () => {
            scopeMode = scopeSelect ? scopeSelect.value : "branch";
            sessionsBundle = await extractAllSessionsForClosing(ctx, scopeMode);
            sessions = Array.isArray(sessionsBundle.sessions) ? sessionsBundle.sessions : [];
            selectedSessionIds = new Set(sessions.filter(s => s.defaultChecked).map(s => s.id));
            if (sessions.length > 0 && selectedSessionIds.size === 0) {
                const firstUnrec = sessions.find(s => !s.alreadyReconciled);
                if (firstUnrec) selectedSessionIds.add(firstUnrec.id);
            }
            renderSessionsChecklist();
        };

        if (scopeSelect) scopeSelect.addEventListener("change", reloadSessionsList);
        overlay.querySelector("#pfsSelUnrecBtn").addEventListener("click", () => {
            selectedSessionIds = new Set(sessions.filter(s => !s.alreadyReconciled).map(s => s.id));
            renderSessionsChecklist();
        });
        overlay.querySelector("#pfsSelAllSessBtn").addEventListener("click", () => {
            selectedSessionIds = new Set(sessions.map(s => s.id));
            renderSessionsChecklist();
        });
        overlay.querySelector("#pfsSelNoneSessBtn").addEventListener("click", () => {
            selectedSessionIds = new Set();
            renderSessionsChecklist();
        });

        overlay.querySelector("#pfsRetryExtractBtn").addEventListener("click", async () => {
            const retryBtn = overlay.querySelector("#pfsRetryExtractBtn");
            retryBtn.disabled = true;
            retryBtn.textContent = "جاري التحديث...";
            await reloadSessionsList();
            retryBtn.disabled = false;
            retryBtn.textContent = "🔄 تحديث الجلسات";
        });

        let isSavingClose = false;
        const executeSave = async (triggerJulebClose) => {
            if (isSavingClose) return;
            errorBox.style.display = "none";
            if (!ctx.serverOnline) {
                const pingCheck = await sendBgMessage("PING_SERVER");
                if (!pingCheck.ok) {
                    errorBox.textContent = "السيرفر المحلي غير مشغّل على المنفذ 8080. شغّل Pharmacy_Local_Server.bat ثم أعد المحاولة.";
                    errorBox.style.display = "block";
                    return;
                }
            }

            if (sysCashInput.value === "" || isNaN(Number(sysCashInput.value))) {
                errorBox.textContent = "يرجى إدخال قيمة مبيعات الكاش على السيستم (أو 0 في حال عدم وجود مبيعات كاش).";
                errorBox.style.display = "block";
                sysCashInput.focus();
                return;
            }

            isSavingClose = true;
            const denomRes = getDenomData();
            const btnSaveAndClose = overlay.querySelector("#pfsSaveAndCloseBtn");
            const btnSaveOnly = overlay.querySelector("#pfsSaveOnlyBtn");
            if (btnSaveAndClose) btnSaveAndClose.disabled = true;
            if (btnSaveOnly) btnSaveOnly.disabled = true;

            const chosenSessions = sessions.filter(s => selectedSessionIds.has(s.id));
            const includedSessionIds = chosenSessions.map(s => s.id);
            const includedSessionsSummary = chosenSessions.map(s => ({
                id: s.id,
                name: s.name,
                cashierName: s.cashierName,
                state: s.state,
                cashSales: s.cashTotal
            }));

            const saveRes = await sendBgMessage("SAVE_CLOSING_RECON", {
                date: nowDate,
                time: nowTime,
                closingCash: denomRes.total,
                systemCash: Number(sysCashInput.value),
                openingCash: activeOpenCash,
                baselineMode: "deposit",
                denominations: denomRes.breakdown,
                notes: (overlay.querySelector("#pfsCloseNotesInput").value || "").trim(),
                cashierName: sessionInfo.cashierName || (chosenSessions[0] && chosenSessions[0].cashierName) || (activeOpening && activeOpening.cashierName) || "جوليب POS",
                posSessionId: includedSessionIds[0] || sessionInfo.sessionId || (activeOpening && activeOpening.posSessionId) || null,
                posSessionName: (chosenSessions.length === 1 ? chosenSessions[0].name : null) || sessionInfo.sessionName || (activeOpening && activeOpening.posSessionName) || null,
                configId: sessionInfo.configId || (activeOpening && activeOpening.configId) || null,
                includedSessionIds,
                includedSessionsSummary,
                extractionMethod: currentExtractionMethod
            });

            if (!saveRes.ok) {
                isSavingClose = false;
                if (btnSaveAndClose) btnSaveAndClose.disabled = false;
                if (btnSaveOnly) btnSaveOnly.disabled = false;
                errorBox.textContent = saveRes.error || "تعذّر حفظ التسوية.";
                errorBox.style.display = "block";
                return;
            }

            showToast("✅ تم حفظ تسوية الكاش بنجاح في نظام الصيدلية المالي");
            closeActiveModal();
            renderFloatingToolbar({
                serverOnline: true,
                activeSession: null,
                activeOpening: null,
                todayClosingRecon: saveRes.recon || { date: nowDate, time: nowTime }
            });
        };

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);

        const cancelBtn = overlay.querySelector("#pfsCancelCloseBtn");
        if (cancelBtn) {
            cancelBtn.addEventListener("click", closeActiveModal);
        }

        overlay.querySelector("#pfsSaveAndCloseBtn").addEventListener("click", () => {
            executeSave(false);
        });
    }

    async function handleRouteCheck(forceCheck = false) {
        if (extSettings.extensionEnabled === false) return;
        if (isLoginPage()) return;
        const routeKey = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (!forceCheck && routeKey === lastCheckedRouteKey) return;
        lastCheckedRouteKey = routeKey;
        cachedBranchContext = null;

        const [ctx, printerStatus, updateInfo] = await Promise.all([
            sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() }),
            sendBgMessage("GET_PRINTER_STATUS"),
            sendBgMessage("CHECK_SERVER_UPDATE")
        ]);
        renderFloatingToolbar({
            serverOnline: Boolean(ctx.serverOnline),
            printerOnline: Boolean(printerStatus && printerStatus.printerOnline),
            activeSession: ctx.activeSession || null,
            activeOpening: ctx.activeOpening || ctx.activeSession || null,
            todayClosingRecon: ctx.todayClosingRecon || null,
            posLockMode: ctx.posLockMode || "daily",
            currencySymbol: ctx.currencySymbol || "ج.م",
            updateInfo: (updateInfo && updateInfo.ok) ? updateInfo : null
        });

        if (extSettings.autoPromptOpen && isPosUiRoute()) {
            setTimeout(() => {
                openOpeningModal(false);
            }, 1400);
        }
    }

    function hookSpaNavigation() {
        window.addEventListener("popstate", () => setTimeout(() => handleRouteCheck(false), 300));
        window.addEventListener("hashchange", () => setTimeout(() => handleRouteCheck(false), 300));
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return;
        if (msg.type === "PFS_SETTINGS_UPDATED" && msg.settings) {
            extSettings.barcodeArabicFix = msg.settings.barcodeArabicFix !== false;
            extSettings.themeMode = ["dark", "light", "system"].includes(msg.settings.themeMode) ? msg.settings.themeMode : "system";
            extSettings.autoPromptOpen = msg.settings.autoPromptOpen === true;
            extSettings.autoBackgroundSync = msg.settings.autoBackgroundSync === true;
            applyExtensionThemeToDom();
            applyExtensionEnabledState(msg.settings.extensionEnabled !== false);
            if (extSettings.extensionEnabled) renderFloatingToolbar();
            sendResponse({ ok: true });
            return;
        }
        if (msg.type === "RUN_ANALYTICS_SYNC") {
            fetchBranchAnalyticsSnapshot(msg.payload || {})
                .then(res => sendResponse(res))
                .catch(err => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        } else if (msg.type === "FETCH_ITEM_MOVEMENT_CARD") {
            fetchSingleItemMovementCard(msg.payload || {})
                .then(res => sendResponse(res))
                .catch(err => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        } else if (msg.type === "LOOKUP_BARCODE_IN_JULEB") {
            lookupProductByBarcodeInJuleb(msg.payload || {})
                .then(res => sendResponse(res))
                .catch(err => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }
        if (extSettings.extensionEnabled === false) {
            sendResponse({ ok: false, paused: true });
            return;
        }
        if (msg.type === "TRIGGER_OPEN_MODAL") {
            openOpeningModal(true);
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_CLOSE_MODAL") {
            openClosingModal();
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_LABEL_MODAL") {
            openLabelPrinterModal();
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_EXPORT_MODAL") {
            openProductExportModal();
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_PAYMENTS_MODAL") {
            openDailyPaymentsModal();
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_MOVEMENT_MODAL") {
            openItemMovementAndSyncModal();
            sendResponse({ ok: true });
        } else if (msg.type === "TOGGLE_TOOLBAR_VISIBILITY") {
            toolbarState.hidden = !toolbarState.hidden;
            saveToolbarState().then(() => renderFloatingToolbar());
            sendResponse({ ok: true, hidden: toolbarState.hidden });
        } else if (msg.type === "RESET_TOOLBAR_POSITIONS") {
            toolbarState = {
                hidden: false,
                groups: {
                    ops: { ...DEFAULT_TOOLBAR_GROUPS.ops },
                    analytics: { ...DEFAULT_TOOLBAR_GROUPS.analytics },
                    tools: { ...DEFAULT_TOOLBAR_GROUPS.tools }
                }
            };
            saveToolbarState().then(() => renderFloatingToolbar());
            sendResponse({ ok: true });
        }
    });

    async function scheduleAutoAnalyticsSync() {
        if (extSettings.extensionEnabled === false || extSettings.autoBackgroundSync !== true || isLoginPage()) return;
        try {
            const meta = await sendBgMessage("GET_ANALYTICS_SNAPSHOT", { metaOnly: true });
            const lastAt = (meta && meta.updatedAt) ? Number(meta.updatedAt) : 0;
            const ageMs = Date.now() - lastAt;
            if (!meta || !meta.exists || ageMs > 30 * 60 * 1000) {
                await fetchBranchAnalyticsSnapshot({ periodDays: 90 });
            }
        } catch (_) {}
    }

    (async () => {
        await Promise.all([loadToolbarState(), loadExtSettings()]);
        if (typeof MutationObserver === "function" && document.body) {
            const themeObs = new MutationObserver(() => applyExtensionThemeToDom());
            themeObs.observe(document.body, { childList: true });
        }
        try {
            const mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)");
            if (mq && mq.addEventListener) {
                mq.addEventListener("change", applyExtensionThemeToDom);
            }
        } catch (_) {}
        try {
            if (chrome.storage && chrome.storage.onChanged) {
                chrome.storage.onChanged.addListener((changes, areaName) => {
                    if (areaName !== "local" || !changes.pfsSettings) return;
                    const st = changes.pfsSettings.newValue || {};
                    extSettings.barcodeArabicFix = st.barcodeArabicFix !== false;
                    extSettings.themeMode = ["dark", "light", "system"].includes(st.themeMode) ? st.themeMode : "system";
                    extSettings.autoPromptOpen = st.autoPromptOpen === true;
                    extSettings.autoBackgroundSync = st.autoBackgroundSync === true;
                    applyExtensionThemeToDom();
                    applyExtensionEnabledState(st.extensionEnabled !== false);
                    if (extSettings.extensionEnabled) renderFloatingToolbar();
                });
            }
        } catch (_) {}

        setupPassiveBarcodeListener();
        hookSpaNavigation();
        if (extSettings.extensionEnabled) {
            handleRouteCheck(true);
            setTimeout(scheduleAutoAnalyticsSync, 7000);
        }
    })();
})();
