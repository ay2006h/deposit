#!/usr/bin/env python3
"""
Pharmacy Financial System - Local Shared Server (Python 3 Stdlib Fallback)
Unifies data across all browsers and LAN devices via ./data/pharmacy_db.json
"""

import json
import os
import shutil
import socket
import time
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("PORT", "8080"))
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT_DIR, "data")
DB_FILE = os.path.join(DATA_DIR, "pharmacy_db.json")
DB_TMP_FILE = os.path.join(DATA_DIR, "pharmacy_db.tmp.json")
DB_BACKUP_FILE = os.path.join(DATA_DIR, "pharmacy_db.backup.json")
POS_SESSION_FILE = os.path.join(DATA_DIR, "pos_sessions.json")
POS_SESSION_TMP_FILE = os.path.join(DATA_DIR, "pos_sessions.tmp.json")
LABEL_RECIPES_FILE = os.path.join(DATA_DIR, "label_recipes.json")
LABEL_RECIPES_TMP_FILE = os.path.join(DATA_DIR, "label_recipes.tmp.json")

os.makedirs(DATA_DIR, exist_ok=True)


def read_db():
    if not os.path.exists(DB_FILE):
        return {"exists": False, "updatedAt": 0, "state": None}
    try:
        with open(DB_FILE, "r", encoding="utf-8") as f:
            parsed = json.load(f)
        if isinstance(parsed, dict) and "state" in parsed:
            return {
                "exists": True,
                "updatedAt": int(parsed.get("updatedAt") or (os.path.getmtime(DB_FILE) * 1000)),
                "state": parsed["state"],
            }
        return {
            "exists": True,
            "updatedAt": int(parsed.get("_updatedAt") or (os.path.getmtime(DB_FILE) * 1000)),
            "state": parsed,
        }
    except Exception:
        if os.path.exists(DB_BACKUP_FILE):
            try:
                with open(DB_BACKUP_FILE, "r", encoding="utf-8") as bf:
                    bp = json.load(bf)
                return {
                    "exists": True,
                    "updatedAt": int(bp.get("updatedAt") or (time.time() * 1000)),
                    "state": bp.get("state", bp),
                }
            except Exception:
                pass
        return {"exists": False, "updatedAt": 0, "state": None}


def write_db(state_obj):
    updated_at = int(time.time() * 1000)
    clean_state = dict(state_obj)
    clean_state["currentUser"] = None
    clean_state["_updatedAt"] = updated_at
    envelope = {
        "updatedAt": updated_at,
        "state": clean_state,
    }
    if os.path.exists(DB_FILE):
        try:
            shutil.copyfile(DB_FILE, DB_BACKUP_FILE)
        except Exception:
            pass
    with open(DB_TMP_FILE, "w", encoding="utf-8") as f:
        json.dump(envelope, f, ensure_ascii=False, indent=2)
    os.replace(DB_TMP_FILE, DB_FILE)
    return updated_at


def read_pos_session():
    if not os.path.exists(POS_SESSION_FILE):
        return {"updatedAt": 0, "activeSession": None, "lastClosed": None}
    try:
        with open(POS_SESSION_FILE, "r", encoding="utf-8") as f:
            parsed = json.load(f)
        return {
            "updatedAt": int(parsed.get("updatedAt") or 0),
            "activeSession": parsed.get("activeSession"),
            "lastClosed": parsed.get("lastClosed"),
        }
    except Exception:
        return {"updatedAt": 0, "activeSession": None, "lastClosed": None}


def write_pos_session(active_session, last_closed):
    updated_at = int(time.time() * 1000)
    envelope = {
        "updatedAt": updated_at,
        "activeSession": active_session,
        "lastClosed": last_closed,
    }
    with open(POS_SESSION_TMP_FILE, "w", encoding="utf-8") as f:
        json.dump(envelope, f, ensure_ascii=False, indent=2)
    os.replace(POS_SESSION_TMP_FILE, POS_SESSION_FILE)
    return updated_at


def read_label_recipes():
    if not os.path.exists(LABEL_RECIPES_FILE):
        return {"updatedAt": 0, "pinnedRecipes": [], "customMedicines": [], "printHistory": [], "settings": {}}
    try:
        with open(LABEL_RECIPES_FILE, "r", encoding="utf-8") as f:
            parsed = json.load(f)
        return {
            "updatedAt": int(parsed.get("updatedAt") or 0),
            "pinnedRecipes": parsed.get("pinnedRecipes") or [],
            "customMedicines": parsed.get("customMedicines") or [],
            "printHistory": parsed.get("printHistory") or [],
            "settings": parsed.get("settings") or {},
        }
    except Exception:
        return {"updatedAt": 0, "pinnedRecipes": [], "customMedicines": [], "printHistory": [], "settings": {}}


def write_label_recipes(payload):
    updated_at = int(time.time() * 1000)
    envelope = {
        "updatedAt": updated_at,
        "pinnedRecipes": payload.get("pinnedRecipes") if isinstance(payload.get("pinnedRecipes"), list) else [],
        "customMedicines": payload.get("customMedicines") if isinstance(payload.get("customMedicines"), list) else [],
        "printHistory": payload.get("printHistory") if isinstance(payload.get("printHistory"), list) else [],
        "settings": payload.get("settings") if isinstance(payload.get("settings"), dict) else {},
    }
    with open(LABEL_RECIPES_TMP_FILE, "w", encoding="utf-8") as f:
        json.dump(envelope, f, ensure_ascii=False, indent=2)
    os.replace(LABEL_RECIPES_TMP_FILE, LABEL_RECIPES_FILE)
    return updated_at


class PharmacyRequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        origin = self.headers.get("Origin") if hasattr(self, "headers") and self.headers else None
        if origin and origin != "null":
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        else:
            self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Access-Control-Request-Private-Network")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()

    def send_json(self, code, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/ping":
            self.send_json(200, {"ok": True, "serverId": "pharmacy-unified-server", "version": "3.3.1", "unified": True, "port": PORT, "posBridge": True, "labelBridge": True})
            return
        if parsed.path == "/api/pos/session":
            pos = read_pos_session()
            self.send_json(200, {"ok": True, "updatedAt": pos["updatedAt"], "activeSession": pos["activeSession"], "lastClosed": pos["lastClosed"]})
            return
        if parsed.path == "/api/label/recipes":
            lbl = read_label_recipes()
            self.send_json(200, {"ok": True, **lbl})
            return
        if parsed.path == "/api/state":
            db = read_db()
            qs = parse_qs(parsed.query)
            if qs.get("meta", [""])[0] == "1":
                self.send_json(200, {"ok": True, "exists": db["exists"], "updatedAt": db["updatedAt"]})
                return
            self.send_json(200, {"ok": True, "exists": db["exists"], "updatedAt": db["updatedAt"], "state": db["state"]})
            return
        if parsed.path.startswith("/data/") or parsed.path == "/data":
            self.send_error(403, "Forbidden")
            return
        if parsed.path == "/favicon.ico" and not os.path.exists(os.path.join(ROOT_DIR, "favicon.ico")):
            self.path = "/favicon.svg"
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path in ("/api/pos/session-open", "/api/pos/session-close"):
            length = int(self.headers.get("Content-Length", "0"))
            if length > 20 * 1024 * 1024:
                self.send_json(413, {"ok": False, "error": "Payload too large"})
                return
            raw_body = self.rfile.read(length).decode("utf-8").strip()
            try:
                payload = json.loads(raw_body) if raw_body else {}
            except Exception as err:
                self.send_json(400, {"ok": False, "error": str(err)})
                return
            if parsed.path == "/api/pos/session-open":
                if not isinstance(payload, dict) or not payload:
                    self.send_json(400, {"ok": False, "error": "Invalid session payload"})
                    return
                existing = read_pos_session()
                updated_at = write_pos_session(payload, existing.get("lastClosed"))
                self.send_json(200, {"ok": True, "updatedAt": updated_at})
                return
            last_closed = payload if isinstance(payload, dict) and payload else None
            updated_at = write_pos_session(None, last_closed)
            self.send_json(200, {"ok": True, "updatedAt": updated_at})
            return
        if parsed.path == "/api/label/recipes":
            length = int(self.headers.get("Content-Length", "0"))
            if length > 20 * 1024 * 1024:
                self.send_json(413, {"ok": False, "error": "Payload too large"})
                return
            raw_body = self.rfile.read(length).decode("utf-8").strip()
            try:
                payload = json.loads(raw_body) if raw_body else {}
                if not isinstance(payload, dict):
                    self.send_json(400, {"ok": False, "error": "Invalid JSON object"})
                    return
                updated_at = write_label_recipes(payload)
                self.send_json(200, {"ok": True, "updatedAt": updated_at})
            except Exception as err:
                self.send_json(500, {"ok": False, "error": str(err)})
            return
        if parsed.path == "/api/state":
            length = int(self.headers.get("Content-Length", "0"))
            if length > 20 * 1024 * 1024:
                self.send_json(413, {"ok": False, "error": "Payload too large"})
                return
            raw_body = self.rfile.read(length).decode("utf-8")
            try:
                payload = json.loads(raw_body or "{}")
                next_state = payload.get("state") if isinstance(payload, dict) and "state" in payload else payload
                if not isinstance(next_state, dict):
                    self.send_json(400, {"ok": False, "error": "Invalid state object"})
                    return
                updated_at = write_db(next_state)
                self.send_json(200, {"ok": True, "updatedAt": updated_at})
            except Exception as err:
                self.send_json(500, {"ok": False, "error": str(err)})
            return
        self.send_error(404, "Not Found")

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print("==========================================================")
    print("  Pharmacy Financial System - Shared Local Server Running")
    print("==========================================================")
    print(f"  Local Browser URL : http://localhost:{PORT}")
    try:
        hostname = socket.gethostname()
        for ip in socket.gethostbyname_ex(hostname)[2]:
            if not ip.startswith("127."):
                print(f"  Network (LAN) URL : http://{ip}:{PORT}")
    except Exception:
        pass
    print(f"  Shared Database   : {DB_FILE}")
    print("  Keep this window open while using the system.")
    print("==========================================================")
    httpd = HTTPServer(("0.0.0.0", PORT), PharmacyRequestHandler)
    httpd.serve_forever()
