(() => {
    "use strict";

    let syncTimer = null;
    let isPulling = false;
    let updateBannerShown = false;
    let updateDismissed = false;
    let extensionEnabled = true;

    try {
        chrome.storage.local.get(["pfsSettings"], (d) => {
            extensionEnabled = !((d && d.pfsSettings && d.pfsSettings.extensionEnabled) === false);
        });
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== "local" || !changes.pfsSettings) return;
            const st = changes.pfsSettings.newValue || {};
            extensionEnabled = st.extensionEnabled !== false;
            if (!extensionEnabled) {
                const existing = document.getElementById("pfs-label-update-banner");
                if (existing) existing.remove();
            }
        });
    } catch (_) {}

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

    function isNativeSyncActive() {
        return document.documentElement && document.documentElement.dataset && document.documentElement.dataset.ahlNativeSync === "1";
    }

    function readLocalLabelSnapshot() {
        const pinnedRecipes = safeJsonParse(localStorage.getItem("saudi_rx_pinned_history"), []);
        const printHistory = safeJsonParse(localStorage.getItem("saudi_rx_print_history"), []);
        const customMedicines = safeJsonParse(localStorage.getItem("saudi_medicine_custom_db"), []);
        const defaultMedicineEdits = safeJsonParse(localStorage.getItem("saudi_medicine_default_edits"), {});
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
            printHistory: Array.isArray(printHistory) ? printHistory.slice(0, 300) : [],
            customMedicines: Array.isArray(customMedicines) ? customMedicines : [],
            defaultMedicineEdits: defaultMedicineEdits && typeof defaultMedicineEdits === "object" && !Array.isArray(defaultMedicineEdits) ? defaultMedicineEdits : {},
            pharmacists: Array.isArray(pharmacists) ? pharmacists : [],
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
        if (!extensionEnabled || isPulling || isNativeSyncActive()) return;
        const snapshot = readLocalLabelSnapshot();
        const res = await sendBg("SYNC_LABEL_DATA", snapshot);
        if (res && res.ok && res.data) {
            mergeBackToLocalStorage(res.data);
        }
    }

    function showToastMsg(text) {
        const el = document.createElement("div");
        el.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:999999;background:#0f172a;color:#6ee7b7;border:1px solid #10b981;border-radius:10px;padding:10px 18px;font-family:Cairo,Tahoma,sans-serif;font-size:13px;font-weight:700;direction:rtl;box-shadow:0 12px 28px rgba(0,0,0,0.4);";
        el.textContent = text;
        document.body.appendChild(el);
        setTimeout(() => { if (el.parentNode) el.remove(); }, 4500);
    }

    async function checkUnifiedServerUpdate(force = false) {
        if (!extensionEnabled || isNativeSyncActive()) {
            const existing = document.getElementById("pfs-label-update-banner");
            if (existing) existing.remove();
            return;
        }
        const res = await sendBg("CHECK_SERVER_UPDATE", { force });
        if (!res || !res.ok) return;

        const existing = document.getElementById("pfs-label-update-banner");
        if (res.updateAvailable) {
            updateBannerShown = true;
            if (updateDismissed || existing) return;

            const banner = document.createElement("div");
            banner.id = "pfs-label-update-banner";
            banner.style.cssText = "position:sticky;top:0;z-index:99999;background:linear-gradient(135deg,#0f172a,#1e293b);border-bottom:2px solid #f59e0b;color:#f8fafc;padding:10px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;direction:rtl;font-family:Cairo,Tahoma,sans-serif;";
            banner.innerHTML = `
                <div style="display:flex;align-items:center;gap:8px;font-size:13px;">
                    <span>🔄</span>
                    <strong style="color:#fbbf24;">يتوفر تحديث جديد للسيرفر الموحّد (v${res.latestVersion})</strong>
                    <span style="color:#cbd5e1;font-size:12px;">الإصدار الحالي: v${res.runningVersion || "?"} — التحديث يخدم برنامج الملصقات والحسابات معاً</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <a href="${res.downloadUrl}" target="_blank" rel="noopener" style="background:#10b981;color:#fff;padding:6px 12px;border-radius:8px;text-decoration:none;font-size:12.5px;font-weight:700;">⬇ تحميل وتحديث السيرفر</a>
                    <button type="button" id="pfsLabelDismissUpdate" style="background:#334155;color:#e2e8f0;border:none;padding:6px 10px;border-radius:8px;cursor:pointer;font-size:12px;">لاحقاً</button>
                </div>
            `;
            document.body.prepend(banner);
            banner.querySelector("#pfsLabelDismissUpdate").addEventListener("click", () => {
                updateDismissed = true;
                banner.remove();
            });
        } else {
            if (existing) existing.remove();
            if (updateBannerShown) {
                updateBannerShown = false;
                updateDismissed = false;
                showToastMsg(`✅ تم تحديث السيرفر الموحّد بنجاح إلى الإصدار v${res.runningVersion}`);
            }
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
        if (target.closest(".h-pin-btn, .p-unpin-btn, #directPrintBtn, #directPrintAllBtn, #btnSaveLabelSettings, #btnSubmitMed, #btnAddUnregistered_1, #btnAddUnregistered_2, #btnAddUnregistered_3")) {
            scheduleSync(650);
        }
    }, true);

    setInterval(() => {
        pushLabelSnapshotNow();
        checkUnifiedServerUpdate(updateBannerShown);
    }, 20000);

    setTimeout(() => {
        pushLabelSnapshotNow();
        checkUnifiedServerUpdate(true);
    }, 1200);
})();
