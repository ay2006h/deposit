function sendBg(type, payload = {}) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type, payload }, (res) => {
            resolve(res || { ok: false });
        });
    });
}

async function initPopup() {
    const statusBadge = document.getElementById("serverStatusBadge");
    const sessionCard = document.getElementById("sessionInfoCard");
    const serverUrlInput = document.getElementById("serverUrlInput");
    const depositUrlInput = document.getElementById("depositAppUrlInput");
    const autoOpenChk = document.getElementById("autoPromptOpenChk");
    const saveMsg = document.getElementById("saveMsg");

    const [settingsRes, ctxRes] = await Promise.all([
        sendBg("GET_SETTINGS"),
        sendBg("GET_POS_CONTEXT")
    ]);

    if (settingsRes.ok && settingsRes.settings) {
        serverUrlInput.value = settingsRes.settings.serverUrl;
        depositUrlInput.value = settingsRes.settings.depositAppUrl;
        autoOpenChk.checked = settingsRes.settings.autoPromptOpen !== false;
    }

    if (ctxRes.ok && ctxRes.serverOnline) {
        statusBadge.className = "badge ok";
        statusBadge.textContent = "السيرفر متصل";
    } else {
        statusBadge.className = "badge err";
        statusBadge.textContent = "السيرفر غير متصل";
    }

    const currency = (ctxRes && ctxRes.currencySymbol) || "ج.م";
    if (ctxRes && ctxRes.activeSession) {
        const s = ctxRes.activeSession;
        sessionCard.innerHTML = `
            <div><strong>جلسة مفتوحة مسجّلة:</strong> ${s.posSessionName || "POS"}</div>
            <div>كاش البداية: <strong>${Number(s.openingCash || 0).toFixed(2)} ${currency}</strong> (${s.date || ""} ${s.time || ""})</div>
        `;
    } else {
        sessionCard.innerHTML = `<div>لا توجد جلسة مفتوحة مسجّلة حالياً.</div>`;
    }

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

    document.getElementById("btnOpenPosModal").addEventListener("click", () => sendToActiveTab("TRIGGER_OPEN_MODAL"));
    document.getElementById("btnClosePosModal").addEventListener("click", () => sendToActiveTab("TRIGGER_CLOSE_MODAL"));
    document.getElementById("btnOpenDepositSite").addEventListener("click", () => {
        const url = depositUrlInput.value.trim() || "https://deposit-rust-three.vercel.app/";
        chrome.tabs.create({ url });
    });

    document.getElementById("btnSaveSettings").addEventListener("click", async () => {
        const res = await sendBg("SAVE_SETTINGS", {
            serverUrl: serverUrlInput.value,
            depositAppUrl: depositUrlInput.value,
            autoPromptOpen: autoOpenChk.checked
        });
        if (res.ok) {
            saveMsg.style.color = "#34d399";
            saveMsg.textContent = "تم حفظ الإعدادات.";
            const ping = await sendBg("PING_SERVER");
            statusBadge.className = ping.ok ? "badge ok" : "badge err";
            statusBadge.textContent = ping.ok ? "السيرفر متصل" : "السيرفر غير متصل";
        }
    });
}

document.addEventListener("DOMContentLoaded", initPopup);
