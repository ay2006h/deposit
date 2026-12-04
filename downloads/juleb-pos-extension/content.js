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

    let bypassCloseUntil = 0;
    let pendingCloseButton = null;
    let currentModalType = null;
    let lastCheckedRouteKey = "";
    let promptedOpenKeys = new Set();
    let cachedProductFieldsMeta = null;
    let cachedBranchContext = null;
    let recentScannedItems = [];

    let cachedToolbarContext = {
        serverOnline: false,
        printerOnline: false,
        activeSession: null,
        currencySymbol: "ج.م",
        updateInfo: null
    };

    let toolbarState = {
        left: null,
        top: null,
        pinned: false,
        hidden: false
    };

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
        const configId = configIdParam && /^\d+$/.test(configIdParam) ? Number(configIdParam) : null;
        const cids = getAllowedCompanyIds();
        const info = {
            configId,
            configName: null,
            companyId: cids[0] || null,
            warehouseId: null,
            warehouseName: null,
            locationId: null,
            locationName: null
        };

        try {
            let cfgRows = [];
            if (configId) {
                cfgRows = await odooCallKw("pos.config", "read", [[configId]], {
                    fields: ["id", "name", "company_id", "picking_type_id"]
                });
            } else {
                const domain = cids.length ? [["company_id", "in", cids]] : [];
                cfgRows = await odooCallKw("pos.config", "search_read", [domain], {
                    fields: ["id", "name", "company_id", "picking_type_id"],
                    limit: 1
                });
            }

            if (Array.isArray(cfgRows) && cfgRows.length > 0) {
                const cfg = cfgRows[0];
                info.configId = cfg.id;
                info.configName = cfg.name;
                if (Array.isArray(cfg.company_id)) info.companyId = cfg.company_id[0];

                const pickingTypeId = Array.isArray(cfg.picking_type_id) ? cfg.picking_type_id[0] : null;
                if (pickingTypeId) {
                    const ptRows = await odooCallKw("stock.picking.type", "read", [[pickingTypeId]], {
                        fields: ["id", "warehouse_id", "default_location_src_id"]
                    });
                    if (Array.isArray(ptRows) && ptRows.length > 0) {
                        const pt = ptRows[0];
                        if (Array.isArray(pt.warehouse_id)) {
                            info.warehouseId = pt.warehouse_id[0];
                            info.warehouseName = pt.warehouse_id[1];
                        }
                        if (Array.isArray(pt.default_location_src_id)) {
                            info.locationId = pt.default_location_src_id[0];
                            info.locationName = pt.default_location_src_id[1];
                        }
                    }
                }

                if (info.warehouseId && !info.locationId) {
                    const whRows = await odooCallKw("stock.warehouse", "read", [[info.warehouseId]], {
                        fields: ["id", "name", "lot_stock_id"]
                    });
                    if (Array.isArray(whRows) && whRows.length > 0 && Array.isArray(whRows[0].lot_stock_id)) {
                        info.locationId = whRows[0].lot_stock_id[0];
                        info.locationName = whRows[0].lot_stock_id[1];
                    }
                }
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

    // -------------------------------------------------------------
    // DRAGGABLE / PINNABLE / HIDEABLE FLOATING TOOLBAR
    // -------------------------------------------------------------
    async function loadToolbarState() {
        try {
            const data = await chrome.storage.local.get(["pfsToolbarState"]);
            if (data && data.pfsToolbarState) {
                toolbarState = { ...toolbarState, ...data.pfsToolbarState };
            }
        } catch (_) {}
    }

    async function saveToolbarState() {
        try {
            await chrome.storage.local.set({ pfsToolbarState: toolbarState });
        } catch (_) {}
    }

    function clampToolbarPosition(el) {
        if (!el || toolbarState.left === null || toolbarState.top === null) return;
        const rect = el.getBoundingClientRect();
        const w = rect.width || 360;
        const h = rect.height || 40;
        const maxLeft = Math.max(8, window.innerWidth - w - 8);
        const maxTop = Math.max(8, window.innerHeight - h - 8);
        const left = Math.min(Math.max(8, toolbarState.left), maxLeft);
        const top = Math.min(Math.max(8, toolbarState.top), maxTop);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
    }

    function renderFloatingToolbar(ctxUpdate = null) {
        if (ctxUpdate) {
            cachedToolbarContext = { ...cachedToolbarContext, ...ctxUpdate };
        }

        let toolbar = document.getElementById("pfs-pos-toolbar");
        let restoreTab = document.getElementById("pfs-pos-restore-tab");

        if (toolbarState.hidden) {
            if (toolbar) toolbar.style.display = "none";
            if (!restoreTab) {
                restoreTab = document.createElement("button");
                restoreTab.id = "pfs-pos-restore-tab";
                restoreTab.type = "button";
                restoreTab.title = "إظهار شريط أدوات الصيدلية (Alt+Shift+P)";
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
            return;
        }

        if (restoreTab) restoreTab.style.display = "none";

        if (!toolbar) {
            toolbar = document.createElement("div");
            toolbar.id = "pfs-pos-toolbar";
            document.body.appendChild(toolbar);
        }

        toolbar.style.display = "inline-flex";
        toolbar.classList.toggle("pinned", Boolean(toolbarState.pinned));

        const dotClass = cachedToolbarContext.serverOnline ? "online" : "offline";
        const printDot = cachedToolbarContext.printerOnline ? "🖨️✓" : "🖨️✕";
        const upd = cachedToolbarContext.updateInfo;
        const updBtnHtml = (upd && upd.updateAvailable)
            ? `<button type="button" class="pfs-pos-btn-mini warn" id="pfsBtnServerUpd" title="يتوفر تحديث جديد للسيرفر الموحّد (v${escapeHtml(upd.latestVersion)})">🔄 تحديث السيرفر</button>`
            : "";

        toolbar.innerHTML = `
            <span class="pfs-drag-handle" id="pfsDragHandle" title="${toolbarState.pinned ? "مثبّت (اضغط 📌 لفك التثبيت)" : "اسحب لتحريك الشريط"}">⠿</span>
            <span class="pfs-pill-dot ${dotClass}" title="حالة السيرفر الموحّد (${cachedToolbarContext.serverOnline ? "متصل" : "غير متصل"}) | الطابعة: ${printDot}"></span>
            <button type="button" class="pfs-pos-btn-mini accent" id="pfsBtnLabels" title="طباعة ملصقات الأدوية بالباركود / GTIN">🏷️ ملصقات</button>
            <button type="button" class="pfs-pos-btn-mini accent" id="pfsBtnPayments" title="ملخص طرق الدفع والمبيعات حسب المستخدم اليوم">💳 المبيعات</button>
            <button type="button" class="pfs-pos-btn-mini" id="pfsBtnOpenCash" title="عدّ الكاش الافتتاحي">💰 الفتح</button>
            <button type="button" class="pfs-pos-btn-mini" id="pfsBtnCloseCash" title="عدّ النقود وغلق الجلسة">🔒 الغلق</button>
            <button type="button" class="pfs-pos-btn-mini" id="pfsBtnExportExcel" title="سحب المنتجات وتصديرها إلى Excel">📊 Excel</button>
            ${updBtnHtml}
            <button type="button" class="pfs-pos-btn-mini ${toolbarState.pinned ? "active" : ""}" id="pfsBtnPinBar" title="${toolbarState.pinned ? "فك تثبيت مكان الشريط" : "تثبيت مكان الشريط"}">${toolbarState.pinned ? "📌" : "📍"}</button>
            <button type="button" class="pfs-pos-btn-mini" id="pfsBtnHideBar" title="إخفاء الشريط (Alt+Shift+P لإظهاره)">—</button>
        `;

        if (toolbarState.left !== null && toolbarState.top !== null) {
            clampToolbarPosition(toolbar);
        }

        const dragHandle = toolbar.querySelector("#pfsDragHandle");
        let isDragging = false;
        let offsetX = 0;
        let offsetY = 0;

        dragHandle.addEventListener("pointerdown", (e) => {
            if (toolbarState.pinned) return;
            isDragging = true;
            const rect = toolbar.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            dragHandle.setPointerCapture(e.pointerId);
            e.preventDefault();
        });

        dragHandle.addEventListener("pointermove", (e) => {
            if (!isDragging) return;
            toolbarState.left = e.clientX - offsetX;
            toolbarState.top = e.clientY - offsetY;
            clampToolbarPosition(toolbar);
        });

        const endDrag = async () => {
            if (!isDragging) return;
            isDragging = false;
            const rect = toolbar.getBoundingClientRect();
            toolbarState.left = rect.left;
            toolbarState.top = rect.top;
            await saveToolbarState();
        };
        dragHandle.addEventListener("pointerup", endDrag);
        dragHandle.addEventListener("pointercancel", endDrag);

        toolbar.querySelector("#pfsBtnLabels").addEventListener("click", () => openLabelPrinterModal());
        toolbar.querySelector("#pfsBtnPayments").addEventListener("click", () => openDailyPaymentsModal());
        toolbar.querySelector("#pfsBtnOpenCash").addEventListener("click", () => openOpeningModal(true));
        toolbar.querySelector("#pfsBtnCloseCash").addEventListener("click", () => openClosingModal(null));
        toolbar.querySelector("#pfsBtnExportExcel").addEventListener("click", () => openProductExportModal());
        const updBtn = toolbar.querySelector("#pfsBtnServerUpd");
        if (updBtn) {
            updBtn.addEventListener("click", () => {
                window.open((upd && upd.downloadUrl) || "https://deposit-rust-three.vercel.app/downloads/Pharmacy_Local_Server.bat", "_blank");
            });
        }
        toolbar.querySelector("#pfsBtnPinBar").addEventListener("click", async () => {
            toolbarState.pinned = !toolbarState.pinned;
            const rect = toolbar.getBoundingClientRect();
            toolbarState.left = rect.left;
            toolbarState.top = rect.top;
            await saveToolbarState();
            renderFloatingToolbar();
            showToast(toolbarState.pinned ? "📌 تم تثبيت مكان الشريط" : "📍 تم فك تثبيت الشريط — يمكنك تحريكه الآن");
        });
        toolbar.querySelector("#pfsBtnHideBar").addEventListener("click", async () => {
            toolbarState.hidden = true;
            await saveToolbarState();
            renderFloatingToolbar();
        });
    }

    window.addEventListener("resize", () => {
        const tb = document.getElementById("pfs-pos-toolbar");
        if (tb && !toolbarState.hidden) clampToolbarPosition(tb);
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
        const clean = normalizeDigits(String(rawInput || "")).trim();
        if (!clean) return { raw: "", gtin: "", expiry: "", batch: "", serial: "" };

        if (clean.includes("(01)")) {
            const mGtin = clean.match(/\(01\)(\d{14})/);
            const mExp = clean.match(/\(17\)(\d{6})/);
            const mBatch = clean.match(/\(10\)([^\(]+)/);
            const mSerial = clean.match(/\(21\)([^\(]+)/);
            let expiry = "";
            if (mExp) {
                const yy = mExp[1].slice(0, 2);
                const mm = mExp[1].slice(2, 4);
                expiry = `20${yy}-${mm}`;
            }
            return {
                raw: clean,
                gtin: mGtin ? mGtin[1] : "",
                expiry,
                batch: mBatch ? mBatch[1].trim() : "",
                serial: mSerial ? mSerial[1].trim() : ""
            };
        }

        if (/^01\d{14}/.test(clean) && clean.length >= 16) {
            const gtin = clean.slice(2, 16);
            const rest = clean.slice(16).replace(/\u001d/g, "");
            let expiry = "";
            const expMatch = rest.match(/17(\d{6})/);
            if (expMatch) {
                expiry = `20${expMatch[1].slice(0, 2)}-${expMatch[1].slice(2, 4)}`;
            }
            return { raw: clean, gtin, expiry, batch: "", serial: "" };
        }

        const digits = clean.replace(/\D/g, "");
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
                attributes: ["string", "type"]
            });
            const keys = Object.keys(fields || {});
            const gtinCandidates = keys.filter(k => /gtin|sfda|moh_code|nphies/i.test(k));
            const costCandidates = keys.filter(k => k === "standard_price" || /purchase_price|cost_price/i.test(k));
            cachedProductFieldsMeta = {
                allKeys: new Set(keys),
                gtinFields: gtinCandidates,
                costFields: costCandidates,
                rawFields: fields || {}
            };
            return cachedProductFieldsMeta;
        } catch (_) {
            cachedProductFieldsMeta = {
                allKeys: new Set(["id", "name", "default_code", "barcode", "lst_price", "standard_price", "qty_available"]),
                gtinFields: [],
                costFields: ["standard_price"],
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

    function findPinnedRecipe(item, labelData) {
        const pinnedList = (labelData && Array.isArray(labelData.pinnedRecipes)) ? labelData.pinnedRecipes : [];
        const customMeds = (labelData && Array.isArray(labelData.customMedicines)) ? labelData.customMedicines : [];

        const itemCodeKeys = [item.gtin, item.barcode, item.default_code].map(normalizeBarcodeKey).filter(Boolean);
        const itemNameKey = normalizeMedNameKey(item.name || item.medicineName);

        for (const rec of pinnedList) {
            const recKeys = [rec.gtin, rec.barcode].map(normalizeBarcodeKey).filter(Boolean);
            if (itemCodeKeys.some(k => recKeys.includes(k))) return rec;
        }

        let mappedMedNameKey = "";
        if (itemCodeKeys.length > 0) {
            const medMatch = customMeds.find(m => itemCodeKeys.includes(normalizeBarcodeKey(m.gtin || m.barcode)));
            if (medMatch) {
                mappedMedNameKey = normalizeMedNameKey(medMatch.nameEn || medMatch.nameAr || medMatch.name);
            }
        }

        for (const rec of pinnedList) {
            const recNameKey = normalizeMedNameKey(rec.medicineName);
            if (!recNameKey) continue;
            if ((itemNameKey && recNameKey === itemNameKey) || (mappedMedNameKey && recNameKey === mappedMedNameKey)) {
                return rec;
            }
        }
        return null;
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

    function showScanBanner(item, pinned, labelData, labelSettings) {
        const old = document.getElementById("pfs-scan-banner");
        if (old) old.remove();

        const banner = document.createElement("div");
        banner.id = "pfs-scan-banner";
        banner.innerHTML = `
            <div style="flex:1;min-width:190px;">
                <div style="font-size:13px;font-weight:800;color:${pinned ? "#6ee7b7" : "#fcd34d"};">
                    ${pinned ? "📌 صنف مثبّت:" : "💊 صنف جديد (غير مثبّت):"} ${escapeHtml(item.name)}
                </div>
                <div style="font-size:11.5px;color:#94a3b8;direction:ltr;text-align:right;">
                    ${escapeHtml(item.gtin || item.barcode || "")}${pinned && pinned.instructions ? ` — ${escapeHtml(pinned.instructions)}` : ""}
                </div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
                ${pinned
                    ? `<button type="button" class="pfs-pos-btn-mini active" id="pfsScanBannerPrint">🖨️ طباعة مباشرة</button>`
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
        if (printBtn && pinned) {
            printBtn.addEventListener("click", async () => {
                clearTimeout(timer);
                const res = await printLabelRecords([{
                    ...pinned,
                    gtin: item.gtin || pinned.gtin,
                    barcode: item.barcode || pinned.barcode,
                    expiryDate: item.expiry || pinned.expiryDate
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
        const labelData = (labelRes && labelRes.data) || { pinnedRecipes: [], customMedicines: [], settings: {} };
        const labelSettings = labelData.settings || {};
        const codeKey = normalizeBarcodeKey(code);
        const customMed = (labelData.customMedicines || []).find(m => normalizeBarcodeKey(m.gtin || m.barcode) === codeKey);

        const item = {
            raw: rawCode,
            productId: odooProd ? odooProd.id : null,
            name: (odooProd && odooProd.name) || (customMed && (customMed.nameEn || customMed.nameAr)) || `صنف باركود ${code}`,
            barcode: (odooProd && odooProd.barcode) || code,
            gtin: code,
            default_code: (odooProd && odooProd.default_code) || "",
            expiry: parsed.expiry || "",
            qty: 1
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

        const pinned = findPinnedRecipe(item, labelData);
        showScanBanner(item, pinned, labelData, labelSettings);
    }

    // Global passive barcode scanner listener (never blocks Juleb input!)
    function setupPassiveBarcodeListener() {
        let scanBuf = "";
        let lastKeyAt = 0;

        document.addEventListener("keydown", (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const target = e.target;
            if (target && typeof target.closest === "function" && target.closest("#pfs-pos-overlay")) return;

            const now = Date.now();
            if (e.key === "Enter" || e.key === "Tab") {
                const candidate = scanBuf.trim();
                scanBuf = "";
                if (candidate.length >= 8 && (/\(01\)|^01\d{14}/.test(candidate) || /^\d{8,18}$/.test(candidate.replace(/\s+/g, "")))) {
                    handlePassiveBarcodeOrGtinScan(candidate);
                    return;
                }
                // Also support typing a barcode in Juleb's product search box + Enter
                if (target && target.tagName === "INPUT" && target.type !== "password") {
                    const val = (target.value || "").trim();
                    if (val.length >= 8 && (/\(01\)|^01\d{14}/.test(val) || /^\d{8,18}$/.test(normalizeDigits(val)))) {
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

        const labelData = (labelRes && labelRes.data) || { pinnedRecipes: [], customMedicines: [], settings: {} };
        const labelSettings = labelData.settings || {};

        // Merge POS cart items + recent passive scans
        const mergedItems = [...cartItems];
        recentScannedItems.forEach(sc => {
            const scKey = normalizeBarcodeKey(sc.gtin || sc.barcode) || normalizeMedNameKey(sc.name);
            const exists = mergedItems.some(it => (normalizeBarcodeKey(it.gtin || it.barcode) || normalizeMedNameKey(it.name)) === scKey);
            if (!exists) mergedItems.push(sc);
        });

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">🏷️ طباعة ملصقات الأدوية (الباركود / GTIN)</h2>
                        <p class="pfs-pos-subtitle">يتحقق من سجل الوصفات المثبتة — يطبع المثبّت مباشرة، ويطلب اختيار الجرعة لغير المثبّت</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${labelRes && labelRes.printerOnline ? "ok" : "err"}">
                        ${labelRes && labelRes.printerOnline ? `🖨️ الطابعة متصلة: ${escapeHtml(labelRes.activePrinter || "جاهزة")}` : "🔴 خادم الطباعة (9123) غير متصل"}
                    </span>
                    <span class="pfs-pos-badge ok">📌 الوصفات المثبتة المتزامنة: ${(labelData.pinnedRecipes || []).length}</span>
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

        let currentItems = [...mergedItems];

        const showErr = (msg) => {
            errBox.textContent = msg;
            errBox.style.display = msg ? "block" : "none";
        };

        const openDosageEditor = (item, existingRecipe = null) => {
            const defForm = (existingRecipe && existingRecipe.doseForm) || "قرص";
            const defQty = (existingRecipe && existingRecipe.doseQty) || "1";
            const defFreq = (existingRecipe && existingRecipe.doseFreq) || "مرتين يومياً";
            const defTiming = (existingRecipe && existingRecipe.doseTiming !== undefined) ? existingRecipe.doseTiming : "بعد الأكل";
            const defDuration = (existingRecipe && existingRecipe.doseDuration) || "";
            const defExpiry = item.expiry || (existingRecipe && existingRecipe.expiryDate) || "";
            const defPicto = (existingRecipe && existingRecipe.pictograms) || { morning: true, noon: false, evening: true, bedtime: false };
            const defWarns = (existingRecipe && Array.isArray(existingRecipe.warnings)) ? existingRecipe.warnings : ["يحفظ بعيداً عن متناول الأطفال"];

            dosageContainer.innerHTML = `
                <div class="pfs-dosage-panel">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
                        <strong style="color:#38bdf8;font-size:14px;">💊 اختيار الجرعة: ${escapeHtml(item.name || item.medicineName || "دواء")}</strong>
                        <span style="font-size:11.5px;color:#94a3b8;direction:ltr;">${escapeHtml(item.gtin || item.barcode || "")}</span>
                    </div>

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
                        <input type="text" class="pfs-pos-input" id="pfsDoseInstructions" value="${escapeHtml((existingRecipe && existingRecipe.instructions) || buildArabicInstructions({ doseForm: defForm, doseQty: defQty, doseFreq: defFreq, doseTiming: defTiming, doseDuration: defDuration }))}">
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
                    id: existingRecipe ? existingRecipe.id : Date.now(),
                    gtin: item.gtin || item.barcode || "",
                    barcode: item.barcode || item.gtin || "",
                    medicineName: item.name || item.medicineName || "دواء",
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
                        labelData.pinnedRecipes = pinRes.data.pinnedRecipes || labelData.pinnedRecipes;
                        labelData.customMedicines = pinRes.data.customMedicines || labelData.customMedicines;
                    }
                }

                const printRes = await printLabelRecords([rec], labelSettings);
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
                const pinned = findPinnedRecipe(item, labelData);
                const row = document.createElement("div");
                row.className = `pfs-item-row ${pinned ? "pinned" : "unpinned"}`;
                const codeLabel = [item.gtin, item.barcode, item.default_code].filter(Boolean)[0] || "بدون باركود";

                row.innerHTML = `
                    <div class="pfs-item-meta">
                        <div class="pfs-item-name">${escapeHtml(item.name)}</div>
                        <div class="pfs-item-sub">الباركود/GTIN: ${escapeHtml(codeLabel)} | الكمية: ${escapeHtml(item.qty || 1)}</div>
                        ${pinned
                            ? `<div class="pfs-item-inst">📌 مثبّت: ${escapeHtml(pinned.instructions || "")}</div>`
                            : `<div class="pfs-item-inst" style="color:#fcd34d;">⚠️ غير مثبّت في سجل الوصفات — يتطلب اختيار الجرعة</div>`}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${pinned ? `
                            <button type="button" class="pfs-pos-btn-mini active pfs-btn-print-pinned">🖨️ طباعة مباشرة</button>
                            <button type="button" class="pfs-pos-btn-mini pfs-btn-edit-dose">✏️ تعديل الجرعة</button>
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
                            gtin: item.gtin || pinned.gtin,
                            barcode: item.barcode || pinned.barcode,
                            expiryDate: item.expiry || pinned.expiryDate,
                            patientName: patientInput.value.trim()
                        }], labelSettings);
                        if (res && res.ok) showToast(`🖨️ تمت طباعة (${item.name}) مباشرة`);
                        else showErr(`فشلت الطباعة: ${(res && res.error) || "خطأ غير معروف"}`);
                    });
                }

                const editBtn = row.querySelector(".pfs-btn-edit-dose");
                if (editBtn) editBtn.addEventListener("click", () => openDosageEditor(item, pinned));

                const pickBtn = row.querySelector(".pfs-btn-pick-dose");
                if (pickBtn) pickBtn.addEventListener("click", () => openDosageEditor(item, null));

                listEl.appendChild(row);
            });
        };

        const handleScanLookup = async (rawCode) => {
            showErr("");
            const parsed = parseGs1OrBarcode(rawCode);
            if (!parsed.gtin && !parsed.raw) return;

            const codeKey = normalizeBarcodeKey(parsed.gtin || parsed.raw);
            let matchedItem = currentItems.find(it =>
                [it.gtin, it.barcode, it.default_code].map(normalizeBarcodeKey).includes(codeKey)
            );

            if (!matchedItem) {
                const odooProd = await lookupOdooProductByCodeOrName({ code: parsed.gtin || parsed.raw, batch: parsed.batch });
                const customMed = (labelData.customMedicines || []).find(m => normalizeBarcodeKey(m.gtin || m.barcode) === codeKey);
                matchedItem = {
                    name: (odooProd && odooProd.name) || (customMed && (customMed.nameEn || customMed.nameAr)) || `صنف باركود ${parsed.gtin || parsed.raw}`,
                    barcode: (odooProd && odooProd.barcode) || parsed.gtin || parsed.raw,
                    gtin: parsed.gtin || (odooProd && odooProd.barcode) || parsed.raw,
                    default_code: (odooProd && odooProd.default_code) || "",
                    expiry: parsed.expiry || "",
                    qty: 1
                };
                currentItems.unshift(matchedItem);
                recordRecentScannedItem(matchedItem);
                renderItems();
            } else if (parsed.expiry) {
                matchedItem.expiry = parsed.expiry;
            }

            const pinned = findPinnedRecipe(matchedItem, labelData);
            if (pinned) {
                if (autoPrintChk.checked) {
                    const res = await printLabelRecords([{
                        ...pinned,
                        gtin: matchedItem.gtin || pinned.gtin,
                        barcode: matchedItem.barcode || pinned.barcode,
                        expiryDate: matchedItem.expiry || pinned.expiryDate,
                        patientName: patientInput.value.trim()
                    }], labelSettings);
                    if (res && res.ok) {
                        showToast(`⚡ تمت طباعة (${matchedItem.name}) مباشرة`);
                        scanInput.value = "";
                    } else {
                        showErr(`فشلت الطباعة المباشرة: ${(res && res.error) || ""}`);
                    }
                } else {
                    openDosageEditor(matchedItem, pinned);
                }
            } else {
                openDosageEditor(matchedItem, null);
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
                const pinned = findPinnedRecipe(item, labelData);
                if (pinned) {
                    pinnedRecords.push({
                        ...pinned,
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
            const res = await printLabelRecords(pinnedRecords, labelSettings);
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
                xmlRows.push(`<Row>${rowCells.map(c => `<Cell><Data ss:Type="${c.type}">${xmlEscape(c.val)}</Data></Cell>`).join("")}</Row>`);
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

    async function fetchBranchStockQuantMap(locationId) {
        if (!locationId) return null;
        try {
            const groups = await odooCallKw("stock.quant", "read_group", [
                [["location_id", "child_of", locationId]],
                ["product_id", "quantity", "available_quantity", "reserved_quantity"],
                ["product_id"]
            ], {});
            if (!Array.isArray(groups)) return null;
            const map = new Map();
            groups.forEach(g => {
                const pid = Array.isArray(g.product_id) ? g.product_id[0] : null;
                if (!pid) return;
                const qty = g.quantity !== undefined ? Number(g.quantity) : Number(g.available_quantity || 0);
                map.set(pid, qty);
            });
            return map;
        } catch (_) {
            return null;
        }
    }

    async function openProductExportModal() {
        closeActiveModal();
        currentModalType = "export";

        const branch = await resolvePosBranchContext();
        let extractedRows = [];
        let cancelRequested = false;

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">📊 استخراج منتجات جوليب وتصديرها إلى Excel</h2>
                        <p class="pfs-pos-subtitle">يسحب الاسم، رقم الصنف، الباركود، GTIN، الكمية الدقيقة بالفرع، سعر البيع، وسعر الشراء</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ok">🏥 الفرع / المخزن: ${escapeHtml(branch.warehouseName || branch.configName || "الفرع الحالي")}</span>
                    ${branch.locationId ? `<span class="pfs-pos-badge">الموقع: ${escapeHtml(branch.locationName || `#${branch.locationId}`)}</span>` : ""}
                </div>

                <div class="pfs-pos-baseline-box">
                    <span style="color:#94a3b8;font-weight:700;">نطاق المنتجات:</span>
                    <label><input type="radio" name="pfsExportScope" value="pos" checked> منتجات نقطة البيع</label>
                    <label><input type="radio" name="pfsExportScope" value="in_stock"> المتوفرة بالرصيد (&gt; 0)</label>
                    <label><input type="radio" name="pfsExportScope" value="all"> جميع المنتجات</label>
                    <label><input type="radio" name="pfsExportScope" value="dom"> المعروضة بالشاشة</label>
                </div>

                <div class="pfs-pos-baseline-box">
                    <span style="color:#94a3b8;font-weight:700;">احتساب الكمية:</span>
                    <label><input type="radio" name="pfsStockScope" value="branch" ${branch.locationId ? "checked" : ""}> مخزون هذا الفرع فقط</label>
                    <label><input type="radio" name="pfsStockScope" value="company" ${!branch.locationId ? "checked" : ""}> إجمالي مخزون الشركة</label>
                </div>

                <div class="pfs-pos-actions" style="margin-bottom:10px;">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsStartExtractBtn">🚀 بدء سحب المنتجات من جوليب</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-warn" id="pfsCancelExtractBtn" style="display:none;">إيقاف السحب</button>
                </div>

                <div id="pfsExportStatusTxt" style="font-size:12.5px;color:#cbd5e1;margin-bottom:6px;">اختر النطاق واضغط بدء السحب.</div>
                <div class="pfs-progress-wrap"><div class="pfs-progress-bar" id="pfsExportProgressBar"></div></div>
                <div class="pfs-pos-error-box" id="pfsExportWarnBox" style="display:none;"></div>

                <div class="pfs-table-preview" id="pfsExportPreviewWrap" style="display:none;">
                    <table>
                        <thead>
                            <tr>
                                <th>م</th><th>اسم الصنف</th><th>رقم الصنف</th><th>الباركود</th><th>GTIN</th><th>الكمية</th><th>سعر البيع</th><th>سعر الشراء</th>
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
            previewBody.innerHTML = rows.slice(0, 50).map((r, i) => `
                <tr>
                    <td>${i + 1}</td>
                    <td>${escapeHtml(r.name)}</td>
                    <td>${escapeHtml(r.default_code || "-")}</td>
                    <td>${escapeHtml(r.barcode || "-")}</td>
                    <td>${escapeHtml(r.gtin || "-")}</td>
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
            progressBar.style.width = "0%";
            renderPreview([]);

            const scopeEl = overlay.querySelector("input[name='pfsExportScope']:checked");
            const scope = scopeEl ? scopeEl.value : "pos";
            const stockScopeEl = overlay.querySelector("input[name='pfsStockScope']:checked");
            const stockScope = stockScopeEl ? stockScopeEl.value : "branch";

            if (scope === "dom") {
                extractedRows = scrapeVisiblePosScreenProducts();
                progressBar.style.width = "100%";
                statusTxt.textContent = `تم سحب ${extractedRows.length} صنف ظاهر على الشاشة.`;
                renderPreview(extractedRows);
                return;
            }

            startBtn.disabled = true;
            cancelBtn.style.display = "inline-flex";
            statusTxt.textContent = "جاري فحص حقول المنتجات ومخزون الفرع...";

            try {
                const meta = await discoverProductFields();
                const useBranchLocation = stockScope === "branch" && Boolean(branch.locationId);

                let quantMap = null;
                if (useBranchLocation) {
                    statusTxt.textContent = "جاري سحب أرصدة المخزون الدقيقة لهذا الفرع...";
                    quantMap = await fetchBranchStockQuantMap(branch.locationId);
                }

                const rpcContext = {};
                if (useBranchLocation) {
                    if (branch.warehouseId) rpcContext.warehouse = branch.warehouseId;
                    if (branch.locationId) rpcContext.location = branch.locationId;
                }

                let costAllowed = true;
                let fields = ["id", "name", "default_code", "barcode", "lst_price", "qty_available", ...meta.costFields, ...meta.gtinFields]
                    .filter((f, idx, arr) => meta.allKeys.has(f) && arr.indexOf(f) === idx);

                let domain = [];
                if (scope === "pos" && meta.allKeys.has("available_in_pos")) {
                    domain = [["available_in_pos", "=", true]];
                } else if (scope === "in_stock" && !quantMap && meta.allKeys.has("qty_available")) {
                    domain = [["qty_available", ">", 0]];
                }

                let totalCount = 0;
                try {
                    totalCount = await odooCallKw("product.product", "search_count", [domain], { context: rpcContext });
                } catch (_) {}

                const batchSize = 500;
                let offset = 0;
                while (!cancelRequested) {
                    let batch = [];
                    try {
                        batch = await odooCallKw("product.product", "search_read", [domain], {
                            fields,
                            offset,
                            limit: batchSize,
                            order: "id asc",
                            context: rpcContext
                        });
                    } catch (err) {
                        if (costAllowed && /access|denied|standard_price|صلاحية/i.test(err.message || "")) {
                            costAllowed = false;
                            fields = fields.filter(f => !meta.costFields.includes(f));
                            warnBox.textContent = "ملاحظة: حسابك الحالي في جوليب لا يملك صلاحية عرض سعر الشراء (standard_price)، سيتم تصدير باقي البيانات بدون سعر الشراء.";
                            warnBox.style.display = "block";
                            batch = await odooCallKw("product.product", "search_read", [domain], {
                                fields,
                                offset,
                                limit: batchSize,
                                order: "id asc",
                                context: rpcContext
                            });
                        } else {
                            throw err;
                        }
                    }

                    if (!Array.isArray(batch) || batch.length === 0) break;

                    batch.forEach(p => {
                        let gtinVal = "";
                        for (const gf of meta.gtinFields) {
                            if (p[gf]) { gtinVal = String(p[gf]); break; }
                        }
                        if (!gtinVal && p.barcode) gtinVal = String(p.barcode);

                        let costVal = "";
                        if (costAllowed) {
                            for (const cf of meta.costFields) {
                                if (p[cf] !== undefined && p[cf] !== null && p[cf] !== false) {
                                    costVal = Number(p[cf]);
                                    break;
                                }
                            }
                        }

                        const exactQty = quantMap
                            ? (quantMap.has(p.id) ? quantMap.get(p.id) : 0)
                            : (p.qty_available !== undefined ? Number(p.qty_available) : "");

                        if (scope === "in_stock" && (Number(exactQty) || 0) <= 0) {
                            return;
                        }

                        extractedRows.push({
                            name: p.name || "",
                            default_code: p.default_code || "",
                            barcode: p.barcode || "",
                            gtin: gtinVal,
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

                progressBar.style.width = "100%";
                statusTxt.textContent = cancelRequested
                    ? `تم إيقاف السحب — تم جمع ${extractedRows.length} صنف.`
                    : `✅ اكتمل السحب بنجاح: ${extractedRows.length} صنف جاهز للتصدير (${useBranchLocation ? "أرصدة الفرع الدقيقة" : "أرصدة الشركة"}).`;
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
            const headers = ["م", "اسم الصنف", "رقم الصنف", "الباركود", "GTIN", "الكمية المتاحة", "سعر البيع", "سعر الشراء"];
            const sheetRows = extractedRows.map((r, idx) => [
                { type: "Number", val: idx + 1 },
                { type: "String", val: r.name || "" },
                { type: "String", val: r.default_code || "" },
                { type: "String", val: r.barcode || "" },
                { type: "String", val: r.gtin || "" },
                { type: r.qty !== "" && r.qty !== null ? "Number" : "String", val: r.qty ?? "" },
                { type: r.salePrice !== "" && r.salePrice !== null ? "Number" : "String", val: r.salePrice ?? "" },
                { type: r.costPrice !== "" && r.costPrice !== null ? "Number" : "String", val: r.costPrice ?? "" }
            ]);
            downloadExcelSpreadsheetXml([{ name: "Juleb_Products", headers, rows: sheetRows }], `Juleb_Products_${getLocalDateStr()}.xls`);
            showToast(`📥 تم تنزيل ملف Excel (${extractedRows.length} صنف)`);
        });

        csvBtn.addEventListener("click", () => {
            if (!extractedRows.length) return;
            const headers = ["م", "اسم الصنف", "رقم الصنف", "الباركود", "GTIN", "الكمية المتاحة", "سعر البيع", "سعر الشراء"];
            const rows = extractedRows.map((r, idx) => [
                idx + 1, r.name || "", r.default_code || "", r.barcode || "", r.gtin || "",
                r.qty ?? "", r.salePrice ?? "", r.costPrice ?? ""
            ]);
            downloadCsvFile(headers, rows, `Juleb_Products_${getLocalDateStr()}.csv`);
            showToast(`📄 تم تنزيل ملف CSV (${extractedRows.length} صنف)`);
        });
    }

    // -------------------------------------------------------------
    // DAILY PAYMENT METHODS BY USER REPORT
    // -------------------------------------------------------------
    function parseOdooUtcDateToLocalStr(odooDateStr) {
        if (!odooDateStr) return "";
        const iso = odooDateStr.includes("T") ? odooDateStr : odooDateStr.replace(" ", "T") + "Z";
        const d = new Date(iso);
        if (isNaN(d.getTime())) return odooDateStr.substring(0, 10);
        return getLocalDateStr(d);
    }

    function addDaysToIsoDate(dateStr, deltaDays) {
        const d = new Date(`${dateStr}T12:00:00`);
        d.setDate(d.getDate() + deltaDays);
        return getLocalDateStr(d);
    }

    async function fetchDailyPaymentsReport(targetDateStr, branchOnly = true) {
        const branch = await resolvePosBranchContext();
        const prevDay = addDaysToIsoDate(targetDateStr, -1);
        const nextDay = addDaysToIsoDate(targetDateStr, 1);

        const domain = [
            ["state", "!=", "cancel"],
            ["date_order", ">=", `${prevDay} 00:00:00`],
            ["date_order", "<=", `${nextDay} 23:59:59`]
        ];
        if (branchOnly && branch && branch.configId) {
            domain.push(["config_id", "=", branch.configId]);
        }

        // Probe available cashier fields (employee_id may exist in Odoo hr_pos_employee)
        let orderFields = ["id", "name", "date_order", "user_id", "amount_total", "config_id"];
        try {
            const ordMeta = await odooCallKw("pos.order", "fields_get", [], { attributes: ["type"] });
            if (ordMeta && ordMeta.employee_id) orderFields.push("employee_id");
        } catch (_) {}

        const rawOrders = await odooCallKw("pos.order", "search_read", [domain], {
            fields: orderFields,
            order: "id asc",
            limit: 4000
        });

        const orders = (Array.isArray(rawOrders) ? rawOrders : []).filter(o =>
            parseOdooUtcDateToLocalStr(o.date_order) === targetDateStr
        );

        const orderMap = new Map();
        orders.forEach(o => {
            const cashier = (Array.isArray(o.employee_id) && o.employee_id[1])
                ? o.employee_id[1]
                : (Array.isArray(o.user_id) && o.user_id[1] ? o.user_id[1] : "غير محدد");
            orderMap.set(o.id, { ...o, cashier });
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

        orders.forEach(o => {
            const cashier = orderMap.get(o.id).cashier;
            if (!userTotals.has(cashier)) {
                userTotals.set(cashier, { cashier, orderCount: 0, byMethod: {}, total: 0 });
            }
            userTotals.get(cashier).orderCount += 1;
        });

        payments.forEach(p => {
            const oid = Array.isArray(p.pos_order_id) ? p.pos_order_id[0] : p.pos_order_id;
            const ord = orderMap.get(oid);
            if (!ord) return;
            const mName = Array.isArray(p.payment_method_id) ? p.payment_method_id[1] : "أخرى";
            const amt = Number(p.amount) || 0;

            if (!methodTotals.has(mName)) methodTotals.set(mName, { method: mName, count: 0, total: 0 });
            const mEntry = methodTotals.get(mName);
            mEntry.count += 1;
            mEntry.total += amt;

            const uEntry = userTotals.get(ord.cashier);
            uEntry.byMethod[mName] = (uEntry.byMethod[mName] || 0) + amt;
            uEntry.total += amt;
        });

        const methodsList = Array.from(methodTotals.values()).sort((a, b) => b.total - a.total);
        const usersList = Array.from(userTotals.values()).sort((a, b) => b.total - a.total);
        const grandTotal = methodsList.reduce((s, m) => s + m.total, 0);

        return {
            date: targetDateStr,
            branchName: branch.configName || branch.warehouseName || "الفرع",
            orderCount: orders.length,
            methodsList,
            usersList,
            grandTotal
        };
    }

    async function openDailyPaymentsModal() {
        closeActiveModal();
        currentModalType = "payments";

        const ctx = await sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() });
        const currency = ctx.currencySymbol || "ج.م";
        const todayStr = getLocalDateStr();
        let lastReportData = null;

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card wide">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">💳 تقرير طرق الدفع اليوم (حسب كل مستخدم)</h2>
                        <p class="pfs-pos-subtitle">يعرض إجمالي الكاش والشبكة/مدى/فيزا والتأمين وكل طرق الدفع مقسمة حسب كل صيدلي أو كاشير</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إغلاق">✕</button>
                </div>

                <div class="pfs-pos-field-row" style="align-items:flex-end;">
                    <div class="pfs-pos-field">
                        <label>التاريخ</label>
                        <input type="date" class="pfs-pos-input" id="pfsPayReportDate" value="${todayStr}">
                    </div>
                    <div class="pfs-pos-field">
                        <label>النطاق</label>
                        <select class="pfs-select" id="pfsPayReportScope">
                            <option value="branch" selected>نقطة البيع / الفرع الحالي</option>
                            <option value="all">جميع نقاط البيع بالشركة</option>
                        </select>
                    </div>
                    <div class="pfs-pos-field">
                        <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsRunPayReportBtn">🔄 عرض التقرير</button>
                    </div>
                </div>

                <div id="pfsPayReportStatus" style="font-size:12.5px;color:#cbd5e1;margin-bottom:8px;">جاري تحميل بيانات اليوم...</div>
                <div id="pfsPayReportBody"></div>
                <div class="pfs-pos-error-box" id="pfsPayReportErr" style="display:none;"></div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsExportPayXlsBtn" disabled>📥 تصدير التقرير Excel</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsClosePayBtn">إغلاق</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const dateEl = overlay.querySelector("#pfsPayReportDate");
        const scopeEl = overlay.querySelector("#pfsPayReportScope");
        const runBtn = overlay.querySelector("#pfsRunPayReportBtn");
        const statusEl = overlay.querySelector("#pfsPayReportStatus");
        const bodyEl = overlay.querySelector("#pfsPayReportBody");
        const errEl = overlay.querySelector("#pfsPayReportErr");
        const exportBtn = overlay.querySelector("#pfsExportPayXlsBtn");

        const loadReport = async () => {
            errEl.style.display = "none";
            exportBtn.disabled = true;
            runBtn.disabled = true;
            statusEl.textContent = "جاري سحب الفواتير وطرق الدفع من جوليب...";
            bodyEl.innerHTML = "";

            try {
                const rep = await fetchDailyPaymentsReport(dateEl.value || todayStr, scopeEl.value === "branch");
                lastReportData = rep;
                statusEl.textContent = `✅ ${rep.date} (${rep.branchName}) — إجمالي الفواتير: ${rep.orderCount} | الإجمالي: ${formatMoney(rep.grandTotal)} ${currency}`;

                if (rep.orderCount === 0) {
                    bodyEl.innerHTML = `<div class="pfs-pos-stat" style="text-align:center;color:#94a3b8;">لا توجد مبيعات مسجلة في هذا التاريخ.</div>`;
                    return;
                }

                const methodCols = rep.methodsList.map(m => m.method);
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
                    <div class="pfs-table-preview">
                        <table>
                            <thead>
                                <tr>
                                    <th>المستخدم / الصيدلي</th>
                                    <th>الفواتير</th>
                                    ${methodCols.map(mc => `<th>${escapeHtml(mc)}</th>`).join("")}
                                    <th>الإجمالي</th>
                                </tr>
                            </thead>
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

                bodyEl.innerHTML = methodsTableHtml + usersTableHtml;
                exportBtn.disabled = false;
            } catch (err) {
                errEl.textContent = `تعذّر سحب التقرير: ${err.message}`;
                errEl.style.display = "block";
                statusEl.textContent = "حدث خطأ أثناء تحميل التقرير.";
            } finally {
                runBtn.disabled = false;
            }
        };

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsClosePayBtn").addEventListener("click", closeActiveModal);
        runBtn.addEventListener("click", loadReport);
        dateEl.addEventListener("change", loadReport);
        scopeEl.addEventListener("change", loadReport);

        exportBtn.addEventListener("click", () => {
            if (!lastReportData) return;
            const rep = lastReportData;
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
                { name: "Payment_Methods", headers: ["طريقة الدفع", "عدد العمليات", "الإجمالي"], rows: summaryRows },
                { name: "By_User", headers: userHeaders, rows: userRows }
            ], `Juleb_Payments_${rep.date}.xls`);
            showToast("📥 تم تصدير تقرير طرق الدفع إلى Excel");
        });

        loadReport();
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

    async function openOpeningModal(force = false) {
        if (currentModalType === "opening" || currentModalType === "closing") return;
        const [ctx, sessionInfo, printerStatus] = await Promise.all([
            sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() }),
            resolveActiveOdooSessionInfo(),
            sendBgMessage("GET_PRINTER_STATUS")
        ]);
        renderFloatingToolbar({
            serverOnline: Boolean(ctx.serverOnline),
            printerOnline: Boolean(printerStatus && printerStatus.printerOnline),
            activeSession: ctx.activeSession || null,
            currencySymbol: ctx.currencySymbol || "ج.م"
        });

        if (!force && !ctx.autoPromptOpen) return;
        const promptKey = `${sessionInfo.sessionId || sessionInfo.configId || "pos"}:${getLocalDateStr()}`;
        if (!force && (promptedOpenKeys.has(promptKey) || isOpeningRecordedForCurrentSession(ctx.activeSession, sessionInfo))) {
            return;
        }
        promptedOpenKeys.add(promptKey);

        closeActiveModal();
        currentModalType = "opening";

        const currency = ctx.currencySymbol || "ج.م";
        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">عدّ الكاش الافتتاحي — فتح نقطة البيع (جوليب)</h2>
                        <p class="pfs-pos-subtitle">${escapeHtml(ctx.pharmacyName || "")} • يرجى عدّ الفلوس الموجودة في الدرج قبل بدء البيع</p>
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
        const getDenomData = bindDenomInputs(overlay, currency);

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsSkipOpenBtn").addEventListener("click", closeActiveModal);
        overlay.querySelector("#pfsSaveOpenBtn").addEventListener("click", async () => {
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
                showToast(`تم حفظ الكاش الافتتاحي: ${formatMoney(total)} ${currency}`);
            } else {
                showToast("تم الحفظ مؤقتاً بالمتصفح (تأكد من تشغيل السيرفر المحلي)", true);
            }
            renderFloatingToolbar({ activeSession: res.session || ctx.activeSession });
            closeActiveModal();
        });
    }

    async function openClosingModal(closeButtonEl = null) {
        if (currentModalType === "closing") return;
        closeActiveModal();
        currentModalType = "closing";
        pendingCloseButton = closeButtonEl;

        const nowDate = getLocalDateStr();
        const nowTime = getLocalTimeStr();

        const [ctx, extracted] = await Promise.all([
            sendBgMessage("GET_POS_CONTEXT", { date: nowDate, time: nowTime }),
            extractJulebCashSales()
        ]);
        renderFloatingToolbar({
            serverOnline: Boolean(ctx.serverOnline),
            activeSession: ctx.activeSession || null,
            currencySymbol: ctx.currencySymbol || "ج.م"
        });

        const sessionInfo = extracted.sessionInfo || {};
        const currency = ctx.currencySymbol || "ج.م";
        const activeOpenCash = ctx.activeSession && ctx.activeSession.openingCash !== undefined
            ? Number(ctx.activeSession.openingCash)
            : null;
        let currentExtractionMethod = extracted.extractionMethod || "manual";

        const breakdownChipsHtml = (extracted.paymentBreakdown && extracted.paymentBreakdown.length > 0)
            ? `<div class="pfs-pos-badges" style="margin-top:-4px;margin-bottom:12px;">
                ${extracted.paymentBreakdown.map(m => `
                    <span class="pfs-pos-badge ${m.isCash ? "ok" : ""}">${escapeHtml(m.name)}: ${formatMoney(m.total)} ${escapeHtml(currency)}</span>
                `).join("")}
               </div>`
            : "";

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">عدّ النقود وتسوية الكاش — غلق جلسة المبيعات</h2>
                        <p class="pfs-pos-subtitle">عدّ إجمالي الفلوس الموجودة بالدرج بالكامل — يُسجَّل التراكمي تلقائياً في deposit ليطابق إجمالي الدرج آخر الشهر</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إلغاء">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${ctx.serverOnline ? "ok" : "err"}">${ctx.serverOnline ? "🟢 السيرفر الموحّد متصل" : "🔴 السيرفر مغلق (الحفظ يحتاج السيرفر)"}</span>
                    <span class="pfs-pos-badge ${extracted.cashSales !== null ? "ok" : "warn"}" id="pfsExtractBadge">
                        ${extracted.cashSales !== null ? `⚡ ${escapeHtml(extracted.detail || "تم سحب مبيعات الكاش تلقائياً")}` : "⚠️ تعذّر السحب التلقائي — أدخل مبيعات الكاش يدوياً"}
                    </span>
                    ${sessionInfo.sessionName ? `<span class="pfs-pos-badge">جلسة: ${escapeHtml(sessionInfo.sessionName)}</span>` : ""}
                </div>

                ${breakdownChipsHtml}

                ${ctx.isMonthClosed ? `<div class="pfs-pos-error-box">⚠️ تنبيه: شهر (${nowDate.substring(0, 7)}) مقفّل في نظام الصيدلية المالي. لن يتم الحفظ إلا بعد فتح الشهر أو تغيير التاريخ.</div>` : ""}

                <div class="pfs-pos-info-grid">
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">رصيد الدرج السابق في deposit</div>
                        <div class="pfs-pos-stat-val">${formatMoney(ctx.prevShiftCash)} ${escapeHtml(currency)}</div>
                    </div>
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">كاش فتح الجلسة (للعلم)</div>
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
                            <span>كاش السيستم لهذه الوردية (${escapeHtml(currency)})</span>
                            <button type="button" class="pfs-pos-btn-mini" id="pfsRetryExtractBtn">🔄 إعادة سحب من جوليب</button>
                        </label>
                        <input type="number" step="0.01" min="0" class="pfs-pos-input" id="pfsSystemCashInput" value="${extracted.cashSales !== null ? Number(extracted.cashSales).toFixed(2) : ""}" placeholder="0.00">
                    </div>
                    <div class="pfs-pos-field">
                        <label><span>ملاحظات التسوية (اختياري)</span></label>
                        <input type="text" class="pfs-pos-input" id="pfsCloseNotesInput" placeholder="أي ملاحظات حول العجز/الزيادة أو الجلسة...">
                    </div>
                </div>

                <div class="pfs-pos-preview-box" id="pfsLivePreviewBox"></div>
                <div class="pfs-pos-error-box" id="pfsCloseErrorBox" style="display:none;"></div>

                <div class="pfs-pos-actions">
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-primary" id="pfsSaveAndCloseBtn">
                        ${pendingCloseButton ? "💾 حفظ التسوية وإغلاق جلسة جوليب" : "💾 حفظ التسوية في نظام الصيدلية"}
                    </button>
                    ${pendingCloseButton ? `
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsSaveOnlyBtn">حفظ في النظام فقط</button>
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-warn" id="pfsBypassCloseBtn">إغلاق جوليب بدون حفظ</button>
                    ` : `
                    <button type="button" class="pfs-pos-btn pfs-pos-btn-secondary" id="pfsCancelCloseBtn">إلغاء</button>
                    `}
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const sysCashInput = overlay.querySelector("#pfsSystemCashInput");
        const previewBox = overlay.querySelector("#pfsLivePreviewBox");
        const errorBox = overlay.querySelector("#pfsCloseErrorBox");
        const extractBadge = overlay.querySelector("#pfsExtractBadge");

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
                <div class="pfs-pos-preview-line"><span>صافي كاش الوردية الفعلي (بعد طرح السابق ${formatMoney(prevDrawer)}):</span><strong>${formatMoney(shiftCash)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>مبيعات الكاش (السيستم):</span><strong>${formatMoney(systemCash)} ${escapeHtml(currency)}</strong></div>
                <div class="pfs-pos-preview-line"><span>النتيجة:</span><strong style="color:${statusColor};">${statusTxt}</strong></div>
            `;
        };

        const getDenomData = bindDenomInputs(overlay, currency, (res) => {
            latestDenomData = res;
            updateLivePreview();
        });
        latestDenomData = getDenomData();
        updateLivePreview();

        sysCashInput.addEventListener("input", updateLivePreview);

        overlay.querySelector("#pfsRetryExtractBtn").addEventListener("click", async () => {
            const retryBtn = overlay.querySelector("#pfsRetryExtractBtn");
            retryBtn.disabled = true;
            retryBtn.textContent = "جاري السحب...";
            const re = await extractJulebCashSales();
            retryBtn.disabled = false;
            retryBtn.textContent = "🔄 إعادة سحب من جوليب";
            if (re.cashSales !== null) {
                sysCashInput.value = Number(re.cashSales).toFixed(2);
                currentExtractionMethod = re.extractionMethod;
                extractBadge.className = "pfs-pos-badge ok";
                extractBadge.textContent = `⚡ ${re.detail || "تم السحب بنجاح"}`;
                updateLivePreview();
            } else {
                extractBadge.className = "pfs-pos-badge warn";
                extractBadge.textContent = "⚠️ لم يتم العثور على مبيعات كاش تلقائياً — يرجى الإدخال يدوياً";
            }
        });

        const executeSave = async (triggerJulebClose) => {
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

            const denomRes = getDenomData();
            const btnSaveAndClose = overlay.querySelector("#pfsSaveAndCloseBtn");
            const btnSaveOnly = overlay.querySelector("#pfsSaveOnlyBtn");
            if (btnSaveAndClose) btnSaveAndClose.disabled = true;
            if (btnSaveOnly) btnSaveOnly.disabled = true;

            const saveRes = await sendBgMessage("SAVE_CLOSING_RECON", {
                date: nowDate,
                time: nowTime,
                closingCash: denomRes.total,
                systemCash: Number(sysCashInput.value),
                openingCash: activeOpenCash,
                baselineMode: "deposit",
                denominations: denomRes.breakdown,
                notes: (overlay.querySelector("#pfsCloseNotesInput").value || "").trim(),
                cashierName: sessionInfo.cashierName || (ctx.activeSession && ctx.activeSession.cashierName) || "جوليب POS",
                posSessionId: sessionInfo.sessionId || (ctx.activeSession && ctx.activeSession.posSessionId) || null,
                posSessionName: sessionInfo.sessionName || (ctx.activeSession && ctx.activeSession.posSessionName) || null,
                configId: sessionInfo.configId || (ctx.activeSession && ctx.activeSession.configId) || null,
                extractionMethod: currentExtractionMethod
            });

            if (!saveRes.ok) {
                if (btnSaveAndClose) btnSaveAndClose.disabled = false;
                if (btnSaveOnly) btnSaveOnly.disabled = false;
                errorBox.textContent = saveRes.error || "تعذّر حفظ التسوية.";
                errorBox.style.display = "block";
                return;
            }

            showToast("✅ تم حفظ تسوية الكاش بنجاح في نظام الصيدلية المالي");
            const targetBtn = pendingCloseButton;
            pendingCloseButton = null;
            closeActiveModal();
            renderFloatingToolbar({ serverOnline: true, activeSession: null });

            if (triggerJulebClose && targetBtn && document.contains(targetBtn)) {
                bypassCloseUntil = Date.now() + 3500;
                targetBtn.click();
            }
        };

        overlay.querySelector("#pfsModalDismiss").addEventListener("click", () => {
            pendingCloseButton = null;
            closeActiveModal();
        });

        const cancelBtn = overlay.querySelector("#pfsCancelCloseBtn");
        if (cancelBtn) {
            cancelBtn.addEventListener("click", () => {
                pendingCloseButton = null;
                closeActiveModal();
            });
        }

        overlay.querySelector("#pfsSaveAndCloseBtn").addEventListener("click", () => {
            executeSave(Boolean(pendingCloseButton));
        });

        const saveOnlyBtn = overlay.querySelector("#pfsSaveOnlyBtn");
        if (saveOnlyBtn) {
            saveOnlyBtn.addEventListener("click", () => executeSave(false));
        }

        const bypassBtn = overlay.querySelector("#pfsBypassCloseBtn");
        if (bypassBtn) {
            bypassBtn.addEventListener("click", () => {
                const targetBtn = pendingCloseButton;
                pendingCloseButton = null;
                closeActiveModal();
                if (targetBtn && document.contains(targetBtn)) {
                    bypassCloseUntil = Date.now() + 3500;
                    targetBtn.click();
                }
            });
        }
    }

    function isCloseSessionTrigger(el) {
        if (!el) return false;
        const nameAttr = (el.getAttribute("name") || "").toLowerCase();
        if (nameAttr === "action_pos_session_closing_control" || nameAttr === "action_pos_session_validate") {
            return true;
        }
        const rawText = (el.innerText || el.textContent || el.value || "").replace(/\s+/g, " ").trim();
        if (!rawText || rawText.length > 90) return false;

        if (/validate\s*(and|&)\s*close\s*session/i.test(rawText)) return true;
        if (/validate\s*closing\s*(&|and)?\s*post\s*entries/i.test(rawText)) return true;
        if (/تأكيد\s*وإغلاق\s*الجلسة/.test(rawText)) return true;
        if (/اعتماد\s*الإغلاق|ترحيل\s*القيود/.test(rawText)) return true;
        return false;
    }

    function onDocumentClickCapture(e) {
        if (Date.now() < bypassCloseUntil) return;
        const target = e.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.closest("#pfs-pos-overlay") || target.closest("#pfs-pos-toolbar") || target.closest("#pfs-pos-restore-tab") || target.closest("#pfs-scan-banner")) return;

        const clickable = target.closest("button, [role='button'], .button, .btn, a, input[type='submit']");
        if (!clickable || !isCloseSessionTrigger(clickable)) return;

        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") {
            e.stopImmediatePropagation();
        }
        openClosingModal(clickable);
    }

    async function handleRouteCheck(forceCheck = false) {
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
            currencySymbol: ctx.currencySymbol || "ج.م",
            updateInfo: (updateInfo && updateInfo.ok) ? updateInfo : null
        });

        if (isPosUiRoute()) {
            setTimeout(() => {
                openOpeningModal(false);
            }, 1400);
        }
    }

    function hookSpaNavigation() {
        const wrap = (fnName) => {
            const orig = history[fnName];
            if (typeof orig !== "function") return;
            history[fnName] = function(...args) {
                const res = orig.apply(this, args);
                setTimeout(() => handleRouteCheck(false), 300);
                return res;
            };
        };
        wrap("pushState");
        wrap("replaceState");
        window.addEventListener("popstate", () => setTimeout(() => handleRouteCheck(false), 300));
        window.addEventListener("hashchange", () => setTimeout(() => handleRouteCheck(false), 300));
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return;
        if (msg.type === "TRIGGER_OPEN_MODAL") {
            openOpeningModal(true);
            sendResponse({ ok: true });
        } else if (msg.type === "TRIGGER_CLOSE_MODAL") {
            openClosingModal(null);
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
        } else if (msg.type === "TOGGLE_TOOLBAR_VISIBILITY") {
            toolbarState.hidden = !toolbarState.hidden;
            saveToolbarState().then(() => renderFloatingToolbar());
            sendResponse({ ok: true, hidden: toolbarState.hidden });
        }
    });

    (async () => {
        await loadToolbarState();
        document.addEventListener("click", onDocumentClickCapture, true);
        setupPassiveBarcodeListener();
        hookSpaNavigation();
        handleRouteCheck(true);
    })();
})();
