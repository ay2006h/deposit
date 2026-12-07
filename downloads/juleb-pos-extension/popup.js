function sendBg(type, payload = {}) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type, payload }, (res) => {
            resolve(res || { ok: false });
        });
    });
}

function resolveTheme(mode) {
    if (mode === "light" || mode === "dark") return mode;
    try {
        if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
            return "light";
        }
    } catch (_) {}
    return "dark";
}

function applyPopupTheme(mode) {
    const cleanMode = ["dark", "light", "system"].includes(mode) ? mode : "system";
    document.body.dataset.pfsTheme = resolveTheme(cleanMode);
    document.querySelectorAll(".theme-opt-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-theme") === cleanMode);
    });
}

function applyPowerState(enabled) {
    const isEnabled = enabled !== false;
    const powerBar = document.getElementById("extPowerBar");
    const powerLabel = document.getElementById("extPowerLabel");
    const powerBtn = document.getElementById("btnToggleExtensionPower");
    const pausedNotice = document.getElementById("pausedNoticeBox");
    const actionsWrap = document.getElementById("popupActionsWrap");

    if (powerBar) powerBar.classList.toggle("paused", !isEnabled);
    if (powerLabel) powerLabel.textContent = isEnabled ? "الإضافة مفعّلة وتعمل" : "الإضافة متوقفة مؤقتاً";
    if (powerBtn) powerBtn.textContent = isEnabled ? "⏸️ إيقاف مؤقت" : "▶️ تشغيل الإضافة";
    if (pausedNotice) pausedNotice.style.display = isEnabled ? "none" : "block";
    if (actionsWrap) actionsWrap.classList.toggle("paused-actions-dim", !isEnabled);
}

async function initPopup() {
    const statusBadge = document.getElementById("serverStatusBadge");
    const printerBadge = document.getElementById("printerStatusBadge");
    const sessionCard = document.getElementById("sessionInfoCard");
    const updateBox = document.getElementById("popupUpdateBox");
    const updateText = document.getElementById("popupUpdateText");
    const updateLink = document.getElementById("popupUpdateLink");
    const serverUrlInput = document.getElementById("serverUrlInput");
    const printServerUrlInput = document.getElementById("printServerUrlInput");
    const depositUrlInput = document.getElementById("depositAppUrlInput");
    const labelUrlInput = document.getElementById("labelAppUrlInput");
    const dataSoluUrlInput = document.getElementById("dataSoluAppUrlInput");
    const autoOpenChk = document.getElementById("autoPromptOpenChk");
    const autoCloseChk = document.getElementById("autoPromptCloseChk");
    const barcodeFixChk = document.getElementById("barcodeArabicFixChk");
    const lockModeSelect = document.getElementById("posLockModeSelect");
    const saveMsg = document.getElementById("saveMsg");

    const [settingsRes, ctxRes, labelRes, updateRes, snapMetaRes] = await Promise.all([
        sendBg("GET_SETTINGS"),
        sendBg("GET_POS_CONTEXT"),
        sendBg("GET_LABEL_DATA"),
        sendBg("CHECK_SERVER_UPDATE"),
        sendBg("GET_ANALYTICS_SNAPSHOT", { metaOnly: true })
    ]);

    let currentExtensionEnabled = true;
    let currentThemeMode = "system";

    if (settingsRes.ok && settingsRes.settings) {
        serverUrlInput.value = settingsRes.settings.serverUrl;
        printServerUrlInput.value = settingsRes.settings.printServerUrl || "http://127.0.0.1:9123";
        depositUrlInput.value = settingsRes.settings.depositAppUrl;
        labelUrlInput.value = settingsRes.settings.labelAppUrl || "https://label.ahesolu.com";
        if (dataSoluUrlInput) dataSoluUrlInput.value = settingsRes.settings.dataSoluAppUrl || "https://data.ahesolu.com";
        autoOpenChk.checked = settingsRes.settings.autoPromptOpen !== false;
        if (autoCloseChk) autoCloseChk.checked = settingsRes.settings.autoPromptClose !== false;
        if (barcodeFixChk) barcodeFixChk.checked = settingsRes.settings.barcodeArabicFix !== false;
        currentExtensionEnabled = settingsRes.settings.extensionEnabled !== false;
        currentThemeMode = settingsRes.settings.themeMode || "system";
    }

    applyPopupTheme(currentThemeMode);
    applyPowerState(currentExtensionEnabled);

    try {
        const mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)");
        if (mq && mq.addEventListener) {
            mq.addEventListener("change", () => applyPopupTheme(currentThemeMode));
        }
    } catch (_) {}

    if (lockModeSelect) {
        const activeLockMode = (ctxRes && ctxRes.posLockMode) || (settingsRes.ok && settingsRes.settings && settingsRes.settings.posLockMode) || "daily";
        lockModeSelect.value = ["daily", "shift", "unlimited"].includes(activeLockMode) ? activeLockMode : "daily";
    }

    if (ctxRes.ok && ctxRes.serverOnline) {
        statusBadge.className = "badge ok";
        statusBadge.textContent = "8080 متصل";
    } else {
        statusBadge.className = "badge err";
        statusBadge.textContent = "8080 مغلق";
    }

    if (labelRes && labelRes.printerOnline) {
        printerBadge.className = "badge ok";
        printerBadge.textContent = "9123 متصل";
    } else {
        printerBadge.className = "badge err";
        printerBadge.textContent = "9123 مغلق";
    }

    if (updateRes && updateRes.ok && updateRes.updateAvailable) {
        updateBox.style.display = "block";
        updateText.textContent = `🔄 يتوفر تحديث جديد للسيرفر الموحّد (v${updateRes.latestVersion}) — الحالي: v${updateRes.runningVersion}`;
        if (updateRes.downloadUrl) updateLink.href = updateRes.downloadUrl;
    } else {
        updateBox.style.display = "none";
    }

    const currency = (ctxRes && ctxRes.currencySymbol) || "ج.م";
    const pinnedCount = (labelRes && labelRes.data && Array.isArray(labelRes.data.pinnedRecipes))
        ? labelRes.data.pinnedRecipes.length
        : 0;
    const printerName = (labelRes && labelRes.activePrinter) || "غير محددة";
    const verLabel = (updateRes && updateRes.runningVersion) ? `v${updateRes.runningVersion}` : "غير متصل";

    let infoHtml = "";
    const activeOpen = (ctxRes && (ctxRes.activeOpening || ctxRes.activeSession)) || null;
    if (activeOpen) {
        infoHtml += `<div><strong>فتح مسجّل (قيد الوردية):</strong> ${activeOpen.date || ""} ${activeOpen.time || ""} — <strong>${Number(activeOpen.openingCash || 0).toFixed(2)} ${currency}</strong></div>`;
    } else {
        infoHtml += `<div>لا توجد جلسة مفتوحة مسجّلة حالياً.</div>`;
    }
    if (ctxRes && ctxRes.todayClosingRecon) {
        const cr = ctxRes.todayClosingRecon;
        infoHtml += `<div><strong>غلق اليوم:</strong> مسجّل (${cr.time || ""}) — كاش السيستم <strong>${Number(cr.systemCash || 0).toFixed(2)} ${currency}</strong> (${cr.status || ""})</div>`;
    }
    infoHtml += `<div><strong>السيرفر:</strong> ${verLabel} | <strong>الطابعة:</strong> ${printerName} | <strong>المثبتة:</strong> ${pinnedCount}</div>`;
    if (snapMetaRes && snapMetaRes.exists && snapMetaRes.updatedAt) {
        const dtStr = new Date(snapMetaRes.updatedAt).toLocaleString("ar-EG", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "numeric" });
        const bName = (snapMetaRes.meta && snapMetaRes.meta.branchName) || "الفرع";
        infoHtml += `<div><strong>مزامنة DataSolu:</strong> ${bName} (آخر تحديث: ${dtStr})</div>`;
    }
    sessionCard.innerHTML = infoHtml;

    document.getElementById("btnToggleExtensionPower").addEventListener("click", async () => {
        currentExtensionEnabled = !currentExtensionEnabled;
        applyPowerState(currentExtensionEnabled);
        await sendBg("SAVE_SETTINGS", { extensionEnabled: currentExtensionEnabled });
        saveMsg.style.color = currentExtensionEnabled ? "#10b981" : "#f59e0b";
        saveMsg.textContent = currentExtensionEnabled ? "▶️ تم تشغيل الإضافة وتفعيلها." : "⏸️ تم إيقاف الإضافة مؤقتاً.";
    });

    document.querySelectorAll(".theme-opt-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const nextTheme = btn.getAttribute("data-theme") || "system";
            currentThemeMode = nextTheme;
            applyPopupTheme(nextTheme);
            await sendBg("SAVE_SETTINGS", { themeMode: nextTheme });
            saveMsg.style.color = "#10b981";
            saveMsg.textContent =
                nextTheme === "light"
                    ? "☀️ تم التبديل للوضع الفاتح."
                    : nextTheme === "dark"
                    ? "🌙 تم التبديل للوضع الداكن."
                    : "💻 تم ربط المظهر بإعداد النظام.";
        });
    });

    if (barcodeFixChk) {
        barcodeFixChk.addEventListener("change", async () => {
            const enabled = Boolean(barcodeFixChk.checked);
            await sendBg("SAVE_SETTINGS", { barcodeArabicFix: enabled });
            saveMsg.style.color = "#10b981";
            saveMsg.textContent = enabled
                ? "🔤 تم تفعيل التصحيح التلقائي للباركود عند الكتابة بالعربية."
                : "تم إيقاف التصحيح التلقائي للباركود.";
        });
    }

    const sendToActiveTab = async (type) => {
        if (!currentExtensionEnabled) {
            saveMsg.style.color = "#ef4444";
            saveMsg.textContent = "الإضافة متوقفة مؤقتاً — اضغط «تشغيل الإضافة» أولاً.";
            return;
        }
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs && tabs[0];
        if (!tab || !tab.url || !/juleb\.com/i.test(tab.url)) {
            saveMsg.style.color = "#fcd34d";
            saveMsg.textContent = "افتح صفحة جوليب أولاً ثم اضغط الزر.";
            return;
        }
        chrome.tabs.sendMessage(tab.id, { type }, () => window.close());
    };

    document.getElementById("btnLabelModal").addEventListener("click", () => sendToActiveTab("TRIGGER_LABEL_MODAL"));
    document.getElementById("btnExportModal").addEventListener("click", () => sendToActiveTab("TRIGGER_EXPORT_MODAL"));
    document.getElementById("btnPaymentsModal").addEventListener("click", () => sendToActiveTab("TRIGGER_PAYMENTS_MODAL"));
    const moveBtn = document.getElementById("btnMovementModal");
    if (moveBtn) moveBtn.addEventListener("click", () => sendToActiveTab("TRIGGER_MOVEMENT_MODAL"));
    document.getElementById("btnOpenPosModal").addEventListener("click", () => sendToActiveTab("TRIGGER_OPEN_MODAL"));
    document.getElementById("btnClosePosModal").addEventListener("click", () => sendToActiveTab("TRIGGER_CLOSE_MODAL"));
    document.getElementById("btnToggleToolbar").addEventListener("click", () => sendToActiveTab("TOGGLE_TOOLBAR_VISIBILITY"));

    document.getElementById("btnOpenDepositSite").addEventListener("click", () => {
        chrome.tabs.create({ url: depositUrlInput.value.trim() || "https://deposit-rust-three.vercel.app/" });
    });
    document.getElementById("btnOpenLabelSite").addEventListener("click", () => {
        chrome.tabs.create({ url: labelUrlInput.value.trim() || "https://label.ahesolu.com" });
    });
    const dsBtn = document.getElementById("btnOpenDataSoluSite");
    if (dsBtn) {
        dsBtn.addEventListener("click", () => {
            chrome.tabs.create({ url: (dataSoluUrlInput && dataSoluUrlInput.value.trim()) || "https://data.ahesolu.com" });
        });
    }

    document.getElementById("btnSaveSettings").addEventListener("click", async () => {
        const res = await sendBg("SAVE_SETTINGS", {
            serverUrl: serverUrlInput.value,
            printServerUrl: printServerUrlInput.value,
            depositAppUrl: depositUrlInput.value,
            labelAppUrl: labelUrlInput.value,
            dataSoluAppUrl: dataSoluUrlInput ? dataSoluUrlInput.value : "https://data.ahesolu.com",
            autoPromptOpen: autoOpenChk.checked,
            autoPromptClose: autoCloseChk ? autoCloseChk.checked : true,
            barcodeArabicFix: barcodeFixChk ? barcodeFixChk.checked : true,
            themeMode: currentThemeMode,
            extensionEnabled: currentExtensionEnabled,
            posLockMode: lockModeSelect ? lockModeSelect.value : "daily"
        });
        if (res.ok) {
            saveMsg.style.color = "#10b981";
            saveMsg.textContent = "تم حفظ الإعدادات.";
            const ping = await sendBg("PING_SERVER");
            statusBadge.className = ping.ok ? "badge ok" : "badge err";
            statusBadge.textContent = ping.ok ? "8080 متصل" : "8080 مغلق";
            printerBadge.className = ping.printOk ? "badge ok" : "badge err";
            printerBadge.textContent = ping.printOk ? "9123 متصل" : "9123 مغلق";
        }
    });
}

document.addEventListener("DOMContentLoaded", initPopup);
