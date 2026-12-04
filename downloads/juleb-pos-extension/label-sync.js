(() => {
    "use strict";

    let syncTimer = null;
    let isPulling = false;

    function safeJsonParse(raw, fallback) {
        try {
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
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
                resolve({ ok: false, error: err.message });
            }
        });
    }

    function readLocalLabelSnapshot() {
        const pinnedRecipes = safeJsonParse(localStorage.getItem("saudi_rx_pinned_history"), []);
        const printHistory = safeJsonParse(localStorage.getItem("saudi_rx_print_history"), []);
        const customMedicines = safeJsonParse(localStorage.getItem("saudi_medicine_custom_db"), []);
        const pharmacists = safeJsonParse(localStorage.getItem("ahl_pharmacists"), []);

        const settings = {
            pharmacyName: localStorage.getItem("ahl_pharmacy_name") || "",
            pharmacyBranch: localStorage.getItem("ahl_pharmacy_branch") || "",
            pharmacistName: Array.isArray(pharmacists) && pharmacists[0] ? (pharmacists[0].name || pharmacists[0]) : "",
            labelWidth: parseFloat(localStorage.getItem("label_width") || "101.6") || 101.6,
            labelHeight: parseFloat(localStorage.getItem("label_height") || "50.8") || 50.8,
            labelTemplate: localStorage.getItem("label_template") || "emerald",
            printPharmacy: localStorage.getItem("cfg_print_pharmacy") !== "false",
            printPatient: localStorage.getItem("cfg_print_patient") !== "false",
            printPictograms: localStorage.getItem("cfg_print_pictograms") !== "false",
            printWarnings: localStorage.getItem("cfg_print_warnings") !== "false",
            printDates: localStorage.getItem("cfg_print_dates") !== "false",
            printQrCode: localStorage.getItem("cfg_print_qrcode") !== "false",
            printPharmacist: localStorage.getItem("cfg_print_pharmacist") !== "false"
        };

        return {
            pinnedRecipes: Array.isArray(pinnedRecipes) ? pinnedRecipes : [],
            printHistory: Array.isArray(printHistory) ? printHistory.slice(0, 100) : [],
            customMedicines: Array.isArray(customMedicines) ? customMedicines : [],
            settings
        };
    }

    function mergeBackToLocalStorage(mergedData) {
        if (!mergedData || !Array.isArray(mergedData.pinnedRecipes)) return;
        isPulling = true;
        try {
            const currentLocal = safeJsonParse(localStorage.getItem("saudi_rx_pinned_history"), []);
            const localIds = new Set((Array.isArray(currentLocal) ? currentLocal : []).map(r => String(r && r.id)));
            const fromJuleb = mergedData.pinnedRecipes.filter(r => r && r.id && !localIds.has(String(r.id)));
            if (fromJuleb.length > 0) {
                const updated = [...fromJuleb, ...(Array.isArray(currentLocal) ? currentLocal : [])];
                localStorage.setItem("saudi_rx_pinned_history", JSON.stringify(updated));
            }
        } catch (_) {}
        isPulling = false;
    }

    async function pushLabelSnapshotNow() {
        if (isPulling) return;
        const snapshot = readLocalLabelSnapshot();
        const res = await sendBg("SYNC_LABEL_DATA", snapshot);
        if (res && res.ok && res.data) {
            mergeBackToLocalStorage(res.data);
        }
    }

    function scheduleSync(delayMs = 500) {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(pushLabelSnapshotNow, delayMs);
    }

    window.addEventListener("storage", () => scheduleSync(400));
    document.addEventListener("click", (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.closest(".h-pin-btn, .p-unpin-btn, #directPrintBtn, #directPrintAllBtn, #saveSettingsBtn, #btnAddUnregistered_1, #btnAddUnregistered_2, #btnAddUnregistered_3, #saveMedicineModalBtn")) {
            scheduleSync(650);
        }
    }, true);

    setInterval(() => {
        pushLabelSnapshotNow();
    }, 30000);

    setTimeout(pushLabelSnapshotNow, 1200);
})();
