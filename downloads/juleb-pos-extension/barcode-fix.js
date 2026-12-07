(() => {
    "use strict";

    let extensionEnabled = true;
    let barcodeFixEnabled = true;
    let isSynthesizing = false;
    let suppressNextKeypressUntil = 0;

    function loadInitialFlags() {
        try {
            if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(["pfsSettings"], (data) => {
                    const st = (data && data.pfsSettings) || {};
                    extensionEnabled = st.extensionEnabled !== false;
                    barcodeFixEnabled = st.barcodeArabicFix !== false;
                });
            }
        } catch (_) {}
    }

    function bindSettingsChanges() {
        try {
            if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
                chrome.storage.onChanged.addListener((changes, areaName) => {
                    if (areaName !== "local" || !changes.pfsSettings) return;
                    const st = changes.pfsSettings.newValue || {};
                    extensionEnabled = st.extensionEnabled !== false;
                    barcodeFixEnabled = st.barcodeArabicFix !== false;
                });
            }
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
                chrome.runtime.onMessage.addListener((msg) => {
                    if (msg && msg.type === "PFS_SETTINGS_UPDATED" && msg.settings) {
                        extensionEnabled = msg.settings.extensionEnabled !== false;
                        barcodeFixEnabled = msg.settings.barcodeArabicFix !== false;
                    }
                });
            }
        } catch (_) {}
    }

    // Physical US-QWERTY key map indexed by KeyboardEvent.code -> [unshifted, shifted]
    const CODE_TO_US = {
        KeyA: ["a", "A"], KeyB: ["b", "B"], KeyC: ["c", "C"], KeyD: ["d", "D"],
        KeyE: ["e", "E"], KeyF: ["f", "F"], KeyG: ["g", "G"], KeyH: ["h", "H"],
        KeyI: ["i", "I"], KeyJ: ["j", "J"], KeyK: ["k", "K"], KeyL: ["l", "L"],
        KeyM: ["m", "M"], KeyN: ["n", "N"], KeyO: ["o", "O"], KeyP: ["p", "P"],
        KeyQ: ["q", "Q"], KeyR: ["r", "R"], KeyS: ["s", "S"], KeyT: ["t", "T"],
        KeyU: ["u", "U"], KeyV: ["v", "V"], KeyW: ["w", "W"], KeyX: ["x", "X"],
        KeyY: ["y", "Y"], KeyZ: ["z", "Z"],
        Digit0: ["0", ")"], Digit1: ["1", "!"], Digit2: ["2", "@"], Digit3: ["3", "#"],
        Digit4: ["4", "$"], Digit5: ["5", "%"], Digit6: ["6", "^"], Digit7: ["7", "&"],
        Digit8: ["8", "*"], Digit9: ["9", "("],
        Numpad0: ["0", "0"], Numpad1: ["1", "1"], Numpad2: ["2", "2"], Numpad3: ["3", "3"],
        Numpad4: ["4", "4"], Numpad5: ["5", "5"], Numpad6: ["6", "6"], Numpad7: ["7", "7"],
        Numpad8: ["8", "8"], Numpad9: ["9", "9"],
        NumpadAdd: ["+", "+"], NumpadSubtract: ["-", "-"], NumpadMultiply: ["*", "*"],
        NumpadDivide: ["/", "/"], NumpadDecimal: [".", "."],
        Minus: ["-", "_"], Equal: ["=", "+"], BracketLeft: ["[", "{"],
        BracketRight: ["]", "}"], Backslash: ["\\", "|"], Semicolon: [";", ":"],
        Quote: ["'", '"'], Backquote: ["`", "~"], Comma: [",", "<"],
        Period: [".", ">"], Slash: ["/", "?"], Space: [" ", " "]
    };

    // Windows Arabic-101 character mapping (handles multi-char ligature "لا" first when scanning strings)
    const AR_TO_US = {
        "ض": "q", "ص": "w", "ث": "e", "ق": "r", "ف": "t", "غ": "y", "ع": "u", "ه": "i",
        "خ": "o", "ح": "p", "ج": "[", "د": "]", "ش": "a", "س": "s", "ي": "d", "ب": "f",
        "ل": "g", "ا": "h", "ت": "j", "ن": "k", "م": "l", "ك": ";", "ط": "'", "ئ": "z",
        "ء": "x", "ؤ": "c", "ر": "v", "لا": "b", "ى": "n", "ة": "m", "و": ",", "ز": ".",
        "ظ": "/", "ذ": "`",
        // Shift + Arabic-101 variants
        "َ": "Q", "ً": "W", "ُ": "E", "ٌ": "R", "لإ": "T", "إ": "Y", "‘": "U", "÷": "I",
        "×": "O", "؛": "P", "<": "{", ">": "}", "ِ": "A", "ٍ": "S", "]": "D", "[": "F",
        "لأ": "G", "أ": "H", "ـ": "J", "،": "K", "/": "L", "~": "Z", "ْ": "X", "}": "C",
        "{": "V", "لآ": "B", "آ": "N", "’": "M", "؟": "?", "ّ": "~",
        // Arabic-Indic / Persian digits
        "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
        "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9"
    };

    const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF؛،؟]/;

    function isArabicKey(k) {
        return Boolean(k && ARABIC_CHAR_RE.test(String(k)));
    }

    function translateArabicTextToUs(rawText) {
        if (!rawText) return "";
        const s = String(rawText);
        let out = "";
        for (let i = 0; i < s.length; i++) {
            const two = s.slice(i, i + 2);
            if (two === "لا" || two === "لأ" || two === "لإ" || two === "لآ") {
                out += AR_TO_US[two];
                i++;
                continue;
            }
            const ch = s[i];
            out += AR_TO_US[ch] !== undefined ? AR_TO_US[ch] : ch;
        }
        return out;
    }

    try {
        window.__pfsTranslateArabicBarcode = translateArabicTextToUs;
    } catch (_) {}

    function resolveUsCharFromEvent(e) {
        if (!e) return "";
        const entry = e.code ? CODE_TO_US[e.code] : null;
        if (entry) {
            const isLetter = /^Key[A-Z]$/.test(e.code);
            let shifted = Boolean(e.shiftKey);
            if (isLetter && typeof e.getModifierState === "function" && e.getModifierState("CapsLock")) {
                shifted = !shifted;
            }
            return shifted ? entry[1] : entry[0];
        }
        if (e.key && AR_TO_US[e.key] !== undefined) {
            return AR_TO_US[e.key];
        }
        return "";
    }

    function looksLikeBarcodeUs(str) {
        if (!str) return false;
        const clean = String(str).trim();
        if (clean.length < 5) return false;
        // Pure word with no digits/GS1 prefix -> leave human Arabic words untouched
        if (/^\][A-Za-z][0-9A-Za-z]/.test(clean)) return true;
        if (/\(01\)|^01\d{12,}/.test(clean)) return true;
        if (/\d/.test(clean) && !/\s{2,}/.test(clean)) {
            const digitCount = (clean.match(/\d/g) || []).length;
            return digitCount >= 3 || clean.length >= 6;
        }
        return false;
    }

    function isEditableTarget(el) {
        if (!el || el.nodeType !== 1) return false;
        const tag = (el.tagName || "").toUpperCase();
        if (tag === "TEXTAREA") return !el.readOnly && !el.disabled;
        if (tag === "INPUT") {
            const t = (el.type || "text").toLowerCase();
            if (["button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color", "hidden"].includes(t)) {
                return false;
            }
            return !el.readOnly && !el.disabled;
        }
        return Boolean(el.isContentEditable);
    }

    function dispatchUsSyntheticKeyEvents(target, usChar, code) {
        const docTarget = target && target.nodeType === 1 ? target : (document.activeElement || document.body);
        if (!docTarget || !usChar) return;
        const charCode = usChar.charCodeAt(0);
        const keyCode = (usChar >= "a" && usChar <= "z") ? usChar.toUpperCase().charCodeAt(0) : charCode;

        const buildEvent = (type) => {
            const ev = new KeyboardEvent(type, {
                key: usChar,
                code: code || "",
                bubbles: true,
                cancelable: true,
                composed: true
            });
            try {
                Object.defineProperty(ev, "keyCode", { get: () => keyCode });
                Object.defineProperty(ev, "which", { get: () => keyCode });
                if (type === "keypress") {
                    Object.defineProperty(ev, "charCode", { get: () => charCode });
                }
            } catch (_) {}
            return ev;
        };

        isSynthesizing = true;
        try {
            docTarget.dispatchEvent(buildEvent("keydown"));
            docTarget.dispatchEvent(buildEvent("keypress"));
            docTarget.dispatchEvent(buildEvent("keyup"));
        } finally {
            isSynthesizing = false;
        }
    }

    function setNativeInputValue(el, nextValue) {
        if (!el) return;
        const tag = (el.tagName || "").toUpperCase();
        const proto = tag === "TEXTAREA"
            ? window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement && window.HTMLInputElement.prototype;
        const setter = proto && Object.getOwnPropertyDescriptor(proto, "value") && Object.getOwnPropertyDescriptor(proto, "value").set;
        if (setter) {
            setter.call(el, nextValue);
        } else {
            el.value = nextValue;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // Fast-scan burst tracker for focused <input>/<textarea>
    let burst = {
        target: null,
        lastTs: 0,
        usBuf: "",
        rawBuf: "",
        hasArabic: false,
        timer: null
    };

    function resetBurst() {
        if (burst.timer) {
            clearTimeout(burst.timer);
            burst.timer = null;
        }
        burst.target = null;
        burst.lastTs = 0;
        burst.usBuf = "";
        burst.rawBuf = "";
        burst.hasArabic = false;
    }

    function rewriteBurstInInput(el) {
        if (!el || !burst.hasArabic || burst.usBuf.length < 4 || !looksLikeBarcodeUs(burst.usBuf)) {
            return false;
        }
        const curVal = String(el.value || "");
        if (!curVal) return false;

        let nextVal = "";
        if (burst.rawBuf && curVal.endsWith(burst.rawBuf)) {
            nextVal = curVal.slice(0, curVal.length - burst.rawBuf.length) + burst.usBuf;
        } else if (burst.rawBuf && curVal.includes(burst.rawBuf)) {
            nextVal = curVal.replace(burst.rawBuf, burst.usBuf);
        } else {
            const translatedWhole = translateArabicTextToUs(curVal);
            if (translatedWhole !== curVal && looksLikeBarcodeUs(translatedWhole)) {
                nextVal = translatedWhole;
            }
        }

        if (nextVal && nextVal !== curVal) {
            setNativeInputValue(el, nextVal);
            return true;
        }
        return false;
    }

    function handleKeydownCapture(e) {
        if (!extensionEnabled || !barcodeFixEnabled || isSynthesizing) return;
        if (e.ctrlKey || e.altKey || e.metaKey) return;

        const active = document.activeElement;
        const editable = isEditableTarget(e.target) ? e.target : (isEditableTarget(active) ? active : null);

        // Mode A: POS global screen (no text field focused) — intercept Arabic keys & re-emit physical US key immediately
        if (!editable) {
            if (e.key && e.key.length <= 2 && (isArabicKey(e.key) || e.key === "Unidentified")) {
                const usChar = resolveUsCharFromEvent(e);
                if (usChar && usChar !== e.key) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    suppressNextKeypressUntil = performance.now() + 40;
                    dispatchUsSyntheticKeyEvents(e.target || document.body, usChar, e.code);
                }
            }
            return;
        }

        // Mode B: Focused input / textarea — fix rapid barcode scan bursts typed under Arabic keyboard layout
        if (e.key === "Enter" || e.key === "Tab") {
            rewriteBurstInInput(editable);
            resetBurst();
            return;
        }

        if (e.key && (e.key.length === 1 || e.key === "لا" || e.key === "لأ" || e.key === "لإ" || e.key === "لآ" || e.key === "Unidentified")) {
            const now = performance.now();
            if (burst.target !== editable || now - burst.lastTs > 90) {
                resetBurst();
                burst.target = editable;
            }
            const usChar = resolveUsCharFromEvent(e) || (e.key.length === 1 ? e.key : translateArabicTextToUs(e.key));
            const rawPiece = e.key === "Unidentified" ? "" : e.key;
            burst.usBuf += usChar;
            burst.rawBuf += rawPiece;
            if (isArabicKey(e.key)) burst.hasArabic = true;
            burst.lastTs = now;

            if (burst.timer) clearTimeout(burst.timer);
            const targetRef = editable;
            burst.timer = setTimeout(() => {
                rewriteBurstInInput(targetRef);
                resetBurst();
            }, 115);
        }
    }

    function handleKeypressCapture(e) {
        if (!extensionEnabled || !barcodeFixEnabled || isSynthesizing) return;
        if (performance.now() < suppressNextKeypressUntil && !isEditableTarget(e.target)) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }

    function handleInputCapture(e) {
        if (!extensionEnabled || !barcodeFixEnabled || isSynthesizing) return;
        const el = e.target;
        if (!isEditableTarget(el)) return;
        const idHint = `${el.id || ""} ${el.name || ""} ${el.placeholder || ""}`;
        if (!/barcode|gtin|gs1|pfsLabelScanInput|باركود/i.test(idHint)) return;

        const val = String(el.value || "");
        if (!val || !ARABIC_CHAR_RE.test(val)) return;
        const translated = translateArabicTextToUs(val);
        if (translated !== val && looksLikeBarcodeUs(translated)) {
            setNativeInputValue(el, translated);
        }
    }

    loadInitialFlags();
    bindSettingsChanges();
    window.addEventListener("keydown", handleKeydownCapture, true);
    window.addEventListener("keypress", handleKeypressCapture, true);
    window.addEventListener("input", handleInputCapture, true);
})();
