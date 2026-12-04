(() => {
    "use strict";

    const DENOMS = [200, 100, 50, 20, 10, 5];
    let bypassCloseUntil = 0;
    let pendingCloseButton = null;
    let currentModalType = null;
    let lastCheckedRouteKey = "";
    let promptedOpenKeys = new Set();
    let cachedPillState = { serverOnline: false, activeSession: null, currencySymbol: "ج.م" };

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
        const res = await fetch(`/web/dataset/call_kw/${model}/${method}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                method: "call",
                params: { model, method, args, kwargs },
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

    async function resolveActiveOdooSessionInfo() {
        const configIdParam = getQueryParam("config_id");
        const configId = configIdParam && /^\d+$/.test(configIdParam) ? Number(configIdParam) : null;
        let sessionId = parseSessionIdFromUrl();

        try {
            if (sessionId) {
                const rows = await odooCallKw("pos.session", "read", [[sessionId]], {
                    fields: ["id", "name", "state", "config_id", "user_id", "cash_register_balance_start", "cash_register_total_entry_encoding", "cash_register_balance_end", "cash_register_balance_end_real"]
                });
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

            const domain = configId
                ? [["config_id", "=", configId], ["state", "in", ["opened", "opening_control", "closing_control"]]]
                : [["state", "in", ["opened", "opening_control", "closing_control"]]];

            const list = await odooCallKw("pos.session", "search_read", [domain], {
                fields: ["id", "name", "state", "config_id", "user_id", "cash_register_balance_start", "cash_register_total_entry_encoding", "cash_register_balance_end", "cash_register_balance_end_real"],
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
        const containers = document.querySelectorAll(".close-pos-popup, .modal-dialog, .o_dialog, .popup, .o_form_view");
        const candidates = [];

        const scanRows = (root) => {
            const rows = root.querySelectorAll("tr, .payment-methods-overview > div, .cash-overview > div, .o_group .o_row, .d-flex");
            rows.forEach(row => {
                const txt = (row.innerText || row.textContent || "").trim();
                if (!txt || txt.length > 260) return;
                const lower = txt.toLowerCase();
                const isCashLabel = /(^|\b)(cash|cash payments|نقدي|كاش|النقدية|مبيعات الكاش|المقبوضات النقدية)(\b|$)/i.test(lower);
                const isExclude = /(expected|opening|difference|closing|count|افتتاحي|الفرق|المتوقع|الإغلاق)/i.test(lower);
                if (isCashLabel && !isExclude) {
                    const num = parseNumericValue(txt);
                    if (num !== null) candidates.push({ value: num, label: txt });
                }
            });
        };

        if (containers.length > 0) {
            containers.forEach(scanRows);
        } else {
            scanRows(document.body);
        }

        if (candidates.length > 0) {
            return {
                cashSales: candidates[0].value,
                method: "dom-scrape",
                detail: candidates[0].label
            };
        }
        return null;
    }

    async function extractJulebCashSales() {
        const info = await resolveActiveOdooSessionInfo();
        let cashSales = null;
        let extractionMethod = "manual";
        let detail = "";

        if (info.sessionId) {
            // Tier 1A: Odoo POS get_closing_control_data
            try {
                const ctrl = await odooCallKw("pos.session", "get_closing_control_data", [[info.sessionId]], {});
                if (ctrl && typeof ctrl === "object") {
                    const dcd = ctrl.default_cash_details;
                    if (dcd && typeof dcd === "object") {
                        if (typeof dcd.payment_amount === "number") {
                            cashSales = dcd.payment_amount;
                            extractionMethod = "odoo-closing-rpc";
                            detail = "تم السحب تلقائياً من get_closing_control_data";
                        } else if (typeof dcd.amount === "number" && typeof dcd.opening === "number") {
                            cashSales = Math.max(0, dcd.amount - dcd.opening);
                            extractionMethod = "odoo-closing-rpc";
                            detail = "تم الاحتساب من صافي الصندوق المتوقع";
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
            } catch (_) {}

            // Tier 1B: Query pos.payment filtered by cash payment methods
            if (cashSales === null) {
                try {
                    const methods = await odooCallKw("pos.payment.method", "search_read", [[["is_cash_count", "=", true]]], {
                        fields: ["id", "name"]
                    });
                    const cashMethodIds = Array.isArray(methods) ? methods.map(m => m.id) : [];
                    if (cashMethodIds.length > 0) {
                        const payments = await odooCallKw("pos.payment", "search_read", [
                            [["session_id", "=", info.sessionId], ["payment_method_id", "in", cashMethodIds]]
                        ], { fields: ["amount"] });
                        if (Array.isArray(payments)) {
                            cashSales = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
                            extractionMethod = "odoo-payments-rpc";
                            detail = `تم تجميع ${payments.length} عملية دفع كاش من الجلسة`;
                        }
                    }
                } catch (_) {}
            }

            // Tier 1C: Fallback to pos.session cash register transaction total
            if (cashSales === null && info.sessionRow) {
                const row = info.sessionRow;
                if (typeof row.cash_register_total_entry_encoding === "number") {
                    cashSales = row.cash_register_total_entry_encoding;
                    extractionMethod = "odoo-session-field";
                    detail = "تم السحب من سجل صندوق الجلسة (cash_register_total_entry_encoding)";
                } else if (typeof row.cash_register_balance_end === "number" && typeof row.cash_register_balance_start === "number") {
                    cashSales = row.cash_register_balance_end - row.cash_register_balance_start;
                    extractionMethod = "odoo-session-field";
                    detail = "تم السحب من فرق رصيد صندوق الجلسة";
                }
            }
        }

        // Tier 2: DOM Scrape (Odoo closing popup / session form)
        if (cashSales === null) {
            const scraped = scrapeCashSalesFromDom();
            if (scraped) {
                cashSales = scraped.cashSales;
                extractionMethod = scraped.method;
                detail = "تم السحب من شاشة إغلاق الجلسة في جوليب";
            }
        }

        return {
            sessionInfo: info,
            cashSales,
            extractionMethod,
            detail
        };
    }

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

    function updateStatusPill(ctx) {
        if (ctx) {
            cachedPillState = {
                serverOnline: Boolean(ctx.serverOnline),
                activeSession: ctx.activeSession || null,
                currencySymbol: ctx.currencySymbol || "ج.م"
            };
        }
        let pill = document.getElementById("pfs-pos-pill");
        if (!pill) {
            pill = document.createElement("div");
            pill.id = "pfs-pos-pill";
            document.body.appendChild(pill);
        }

        const dotClass = cachedPillState.serverOnline ? "online" : "offline";
        const openBadge = cachedPillState.activeSession
            ? `افتتاحي: ${formatMoney(cachedPillState.activeSession.openingCash)} ${escapeHtml(cachedPillState.currencySymbol)}`
            : "لم يُسجّل افتتاحي";

        pill.innerHTML = `
            <span class="pfs-pill-dot ${dotClass}" title="${cachedPillState.serverOnline ? "السيرفر المحلي متصل" : "السيرفر المحلي غير متصل"}"></span>
            <span>${cachedPillState.serverOnline ? "متصل" : "غير متصل"} | ${openBadge}</span>
            <button type="button" class="pfs-pos-btn-mini" id="pfsPillOpenBtn">عدّ الفتح</button>
            <button type="button" class="pfs-pos-btn-mini" id="pfsPillCloseBtn">عدّ الغلق</button>
        `;

        pill.querySelector("#pfsPillOpenBtn").addEventListener("click", () => openOpeningModal(true));
        pill.querySelector("#pfsPillCloseBtn").addEventListener("click", () => openClosingModal(null));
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
        const [ctx, sessionInfo] = await Promise.all([
            sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() }),
            resolveActiveOdooSessionInfo()
        ]);
        updateStatusPill(ctx);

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
                    <span class="pfs-pos-badge ${ctx.serverOnline ? "ok" : "err"}">${ctx.serverOnline ? "🟢 السيرفر المحلي متصل" : "🔴 السيرفر المحلي غير متصل (سيُحفظ مؤقتاً)"}</span>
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
                showToast(`تم الحفظ مؤقتاً بالمتصفح (تأكد من تشغيل السيرفر المحلي)`, true);
            }
            updateStatusPill({ ...ctx, activeSession: res.session || ctx.activeSession });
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
        updateStatusPill(ctx);

        const sessionInfo = extracted.sessionInfo || {};
        const currency = ctx.currencySymbol || "ج.م";
        const activeOpenCash = ctx.activeSession && ctx.activeSession.openingCash !== undefined
            ? Number(ctx.activeSession.openingCash)
            : null;

        const hasDepositPrior = Boolean(ctx.hasPriorRecords || Number(ctx.prevShiftCash) !== 0);
        const defaultBaselineMode = hasDepositPrior ? "deposit" : (activeOpenCash !== null && activeOpenCash > 0 ? "opening" : "deposit");

        let currentExtractionMethod = extracted.extractionMethod || "manual";

        const overlay = document.createElement("div");
        overlay.id = "pfs-pos-overlay";
        overlay.innerHTML = `
            <div class="pfs-pos-card">
                <div class="pfs-pos-header">
                    <div class="pfs-pos-title-wrap">
                        <h2 class="pfs-pos-title">عدّ النقود وتسوية الكاش — غلق جلسة المبيعات</h2>
                        <p class="pfs-pos-subtitle">عدّ الكاش الفعلي بالدرج ليتم حفظ التسوية تلقائياً في نظام الصيدلية المالي (deposit) ثم إغلاق الجلسة</p>
                    </div>
                    <button type="button" class="pfs-pos-close-x" id="pfsModalDismiss" title="إلغاء">✕</button>
                </div>

                <div class="pfs-pos-badges">
                    <span class="pfs-pos-badge ${ctx.serverOnline ? "ok" : "err"}">${ctx.serverOnline ? "🟢 السيرفر المحلي متصل" : "🔴 السيرفر المحلي مغلق (الحفظ يحتاج السيرفر)"}</span>
                    <span class="pfs-pos-badge ${extracted.cashSales !== null ? "ok" : "warn"}" id="pfsExtractBadge">
                        ${extracted.cashSales !== null ? `⚡ ${escapeHtml(extracted.detail || "تم سحب مبيعات الكاش تلقائياً")}` : "⚠️ تعذّر السحب التلقائي — أدخل مبيعات الكاش يدوياً"}
                    </span>
                    ${sessionInfo.sessionName ? `<span class="pfs-pos-badge">جلسة: ${escapeHtml(sessionInfo.sessionName)}</span>` : ""}
                </div>

                ${ctx.isMonthClosed ? `<div class="pfs-pos-error-box">⚠️ تنبيه: شهر (${nowDate.substring(0, 7)}) مقفّل في نظام الصيدلية المالي. لن يتم الحفظ إلا بعد فتح الشهر أو تغيير التاريخ.</div>` : ""}

                <div class="pfs-pos-info-grid">
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">كاش بداية الجلسة المسجّل</div>
                        <div class="pfs-pos-stat-val">${activeOpenCash !== null ? `${formatMoney(activeOpenCash)} ${escapeHtml(currency)}` : "غير مسجّل"}</div>
                    </div>
                    <div class="pfs-pos-stat">
                        <div class="pfs-pos-stat-label">رصيد الدرج السابق (deposit)</div>
                        <div class="pfs-pos-stat-val">${formatMoney(ctx.prevShiftCash)} ${escapeHtml(currency)}</div>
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
                            <span>مبيعات الكاش على السيستم (${escapeHtml(currency)})</span>
                            <button type="button" class="pfs-pos-btn-mini" id="pfsRetryExtractBtn">🔄 إعادة سحب من جوليب</button>
                        </label>
                        <input type="number" step="0.01" min="0" class="pfs-pos-input" id="pfsSystemCashInput" value="${extracted.cashSales !== null ? Number(extracted.cashSales).toFixed(2) : ""}" placeholder="0.00">
                    </div>
                    <div class="pfs-pos-field">
                        <label><span>ملاحظات التسوية (اختياري)</span></label>
                        <input type="text" class="pfs-pos-input" id="pfsCloseNotesInput" placeholder="أي ملاحظات حول العجز/الزيادة أو الجلسة...">
                    </div>
                </div>

                <div class="pfs-pos-baseline-box">
                    <span style="color:#94a3b8;font-weight:700;">أساس احتساب كاش الوردية:</span>
                    <label>
                        <input type="radio" name="pfsBaselineMode" value="deposit" ${defaultBaselineMode === "deposit" ? "checked" : ""}>
                        رصيد الدرج في deposit (${formatMoney(ctx.prevShiftCash)})
                    </label>
                    ${activeOpenCash !== null ? `
                    <label>
                        <input type="radio" name="pfsBaselineMode" value="opening" ${defaultBaselineMode === "opening" ? "checked" : ""}>
                        كاش فتح الجلسة (${formatMoney(activeOpenCash)})
                    </label>` : ""}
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

        const getSelectedBaseline = () => {
            const checked = overlay.querySelector("input[name='pfsBaselineMode']:checked");
            const mode = checked ? checked.value : "deposit";
            const baseVal = mode === "opening" && activeOpenCash !== null ? activeOpenCash : Number(ctx.prevShiftCash || 0);
            return { mode, baseVal };
        };

        let latestDenomData = { total: 0, breakdown: {} };
        const updateLivePreview = () => {
            const closingCash = latestDenomData.total;
            const systemCash = Number(sysCashInput.value) || 0;
            const { baseVal } = getSelectedBaseline();
            const shiftCash = closingCash - baseVal + Number(ctx.shiftDeposits || 0) + Number(ctx.shiftDrawerExpenses || 0);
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
                <div class="pfs-pos-preview-line"><span>صافي كاش الوردية الفعلي:</span><strong>${formatMoney(shiftCash)} ${escapeHtml(currency)}</strong></div>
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
        overlay.querySelectorAll("input[name='pfsBaselineMode']").forEach(r => r.addEventListener("change", updateLivePreview));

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
            const { mode } = getSelectedBaseline();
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
                baselineMode: mode,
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
            updateStatusPill({ ...ctx, serverOnline: true, activeSession: null });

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
        if (target.closest("#pfs-pos-overlay") || target.closest("#pfs-pos-pill")) return;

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

        const ctx = await sendBgMessage("GET_POS_CONTEXT", { date: getLocalDateStr(), time: getLocalTimeStr() });
        updateStatusPill(ctx);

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
        }
    });

    document.addEventListener("click", onDocumentClickCapture, true);
    hookSpaNavigation();
    handleRouteCheck(true);
})();
