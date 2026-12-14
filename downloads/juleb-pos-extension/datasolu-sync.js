(() => {
    "use strict";

    const EXT_VERSION = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "2.4.0";

    if (document.documentElement) {
        document.documentElement.dataset.datasoluExtVersion = EXT_VERSION;
    }

    function sendBg(type, payload = {}) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage({ type, payload }, (res) => {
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

    function announceReady() {
        try {
            window.postMessage({
                source: "datasolu-ext",
                type: "DATASOLU_EXT_READY",
                version: EXT_VERSION
            }, "*");
        } catch (_) {}
    }

    window.addEventListener("message", async (event) => {
        if (event.source !== window || !event.data || event.data.source !== "datasolu-app") return;
        const { requestId, type, payload } = event.data;
        if (!type) return;

        let response = { ok: false, error: "Unknown request" };
        try {
            if (type === "DATASOLU_EXT_PING") {
                const stRes = await sendBg("GET_SETTINGS", {});
                const enabled = !(stRes && stRes.ok && stRes.settings && stRes.settings.extensionEnabled === false);
                response = { ok: true, version: EXT_VERSION, enabled };
            } else if (type === "DATASOLU_GET_SNAPSHOT") {
                response = await sendBg("GET_ANALYTICS_SNAPSHOT", payload || {});
            } else if (type === "DATASOLU_SYNC_NOW") {
                const stRes = await sendBg("GET_SETTINGS", {});
                if (stRes && stRes.ok && stRes.settings && stRes.settings.extensionEnabled === false) {
                    response = { ok: false, paused: true, error: "الإضافة متوقفة مؤقتاً — فعّلها من أيقونة الإضافة في المتصفح." };
                } else {
                    response = await sendBg("REQUEST_JULEB_ANALYTICS_SYNC", payload || {});
                }
            } else if (type === "DATASOLU_GET_ITEM_CARD") {
                const stRes = await sendBg("GET_SETTINGS", {});
                if (stRes && stRes.ok && stRes.settings && stRes.settings.extensionEnabled === false) {
                    response = { ok: false, paused: true, error: "الإضافة متوقفة مؤقتاً — فعّلها من أيقونة الإضافة في المتصفح." };
                } else {
                    response = await sendBg("REQUEST_JULEB_ITEM_CARD", payload || {});
                }
            } else if (type === "DATASOLU_LOOKUP_BARCODE") {
                const stRes = await sendBg("GET_SETTINGS", {});
                if (stRes && stRes.ok && stRes.settings && stRes.settings.extensionEnabled === false) {
                    response = { ok: false, paused: true, error: "الإضافة متوقفة مؤقتاً — فعّلها من أيقونة الإضافة في المتصفح." };
                } else {
                    response = await sendBg("REQUEST_JULEB_LOOKUP_BARCODE", payload || {});
                }
            } else if (type === "DATASOLU_CHECK_UPDATE") {
                response = await sendBg("CHECK_SERVER_UPDATE", payload || {});
            } else if (type === "DATASOLU_GET_SETTINGS") {
                response = await sendBg("GET_SETTINGS", {});
            }
        } catch (err) {
            response = { ok: false, error: err && err.message ? err.message : String(err) };
        }

        try {
            window.postMessage({
                source: "datasolu-ext",
                requestId,
                response
            }, "*");
        } catch (_) {}
    });

    announceReady();
    setTimeout(announceReady, 800);
})();
