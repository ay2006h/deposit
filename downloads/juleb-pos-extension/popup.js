function sendBg(type, payload = {}) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type, payload }, (res) => {
            resolve(res || { ok: false });
        });
    });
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
    const lockModeSelect = document.getElementById("posLockModeSelect");
    const saveMsg = document.getElementById("saveMsg");

    const [settingsRes, ctxRes, labelRes, updateRes, snapMetaRes] = await Promise.all([
        sendBg("GET_SETTINGS"),
        sendBg("GET_POS_CONTEXT"),
        sendBg("GET_LABEL_DATA"),
        sendBg("CHECK_SERVER_UPDATE"),
        sendBg("GET_ANALYTICS_SNAPSHOT", { metaOnly: true })
    ]);

    if (settingsRes.ok && settingsRes.settings) {
        serverUrlInput.value = settingsRes.settings.serverUrl;
        printServerUrlInput.value = settingsRes.settings.printServerUrl || "http://127.0.0.1:9123";
        depositUrlInput.value = settingsRes.settings.depositAppUrl;
        labelUrlInput.value = settingsRes.settings.labelAppUrl || "https://label.ahesolu.com";
        if (dataSoluUrlInput) dataSoluUrlInput.value = settingsRes.settings.dataSoluAppUrl || "https://data.ahesolu.com";
        autoOpenChk.checked = settingsRes.settings.autoPromptOpen !== false;
        if (autoCloseChk) autoCloseChk.checked = settingsRes.settings.autoPromptClose !== false;
    }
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

    const sendToActiveTab = async (type) => {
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
            posLockMode: lockModeSelect ? lockModeSelect.value : "daily"
        });
        if (res.ok) {
            saveMsg.style.color = "#34d399";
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
