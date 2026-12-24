"""Production-ready Python Flask backend for Team Operations Portal."""
import io
import json
import os
import re
import secrets
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time as dt_time, timedelta, timezone
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple

import requests
from requests.adapters import HTTPAdapter
from flask import Flask, Response, jsonify, make_response, request, send_file, send_from_directory

_HTTP_SESSION = requests.Session()
_HTTP_ADAPTER = HTTPAdapter(pool_connections=20, pool_maxsize=20)
_HTTP_SESSION.mount("https://", _HTTP_ADAPTER)
_HTTP_SESSION.mount("http://", _HTTP_ADAPTER)
_EXECUTOR = ThreadPoolExecutor(max_workers=8)

_CACHE_LOCK = threading.Lock()
_TTL_CACHE: Dict[str, Tuple[float, Any]] = {}


def _cache_get(key: str) -> Any:
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _TTL_CACHE.get(key)
        if not entry:
            return None
        exp, val = entry
        if now > exp:
            _TTL_CACHE.pop(key, None)
            return None
        return val


def _cache_set(key: str, val: Any, ttl_sec: float) -> Any:
    with _CACHE_LOCK:
        _TTL_CACHE[key] = (time.monotonic() + ttl_sec, val)
    return val


def _cache_invalidate(prefix: str) -> None:
    with _CACHE_LOCK:
        for k in [k for k in _TTL_CACHE if k.startswith(prefix)]:
            _TTL_CACHE.pop(k, None)

BASE_DIR = Path(__file__).resolve().parent
APP_DIR = BASE_DIR / "app"
ROOT_ENV_LOCAL = BASE_DIR.parent / ".env.local"

SPA_ROUTES = {
    "/",
    "/login",
    "/forms",
    "/forms/builder",
    "/tasks",
    "/reports",
    "/reports/format",
    "/reports/create",
    "/alerts",
    "/users",
    "/no-access",
}

ALL_PAGES = [
    "forms",
    "form-builder",
    "tasks",
    "reports",
    "report-format",
    "create-report",
    "alerts",
    "users",
]

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
PUBLIC_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
IMAGE_DATA_URI_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$", re.I)
MAX_IMAGE_DATA_URI_LEN = 2_000_000  # ~1.5 MB binary


def _is_valid_uuid(val: Any) -> bool:
    return bool(isinstance(val, str) and UUID_RE.match(val.strip()))


def _validate_answers_payload(answers: Any) -> Optional[str]:
    if not isinstance(answers, dict):
        return "Invalid answers format."
    if len(answers) > 150:
        return "Too many form fields submitted."
    for k, v in answers.items():
        if not isinstance(k, str) or len(k) > 120:
            return "Invalid field identifier."
        if isinstance(v, list):
            if len(v) > 100:
                return "Too many selected options."
            for item in v:
                if len(str(item or "")) > 500:
                    return "Option value is too long."
        elif isinstance(v, str):
            if v.startswith("data:image/"):
                if len(v) > MAX_IMAGE_DATA_URI_LEN or not IMAGE_DATA_URI_RE.match(v):
                    return "Invalid or oversized image upload (max ~1.5 MB PNG/JPEG/WebP)."
            elif len(v) > 10000:
                return "Answer text exceeds maximum length."
        elif v is not None and not isinstance(v, (int, float, bool)):
            return "Unsupported answer value type."
    return None


def _load_env_file(path: Path) -> Dict[str, str]:
    values: Dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip().strip('"').strip("'")
    return values


def _get_supabase_config() -> Tuple[str, str]:
    file_env = _load_env_file(ROOT_ENV_LOCAL)
    url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or file_env.get("SUPABASE_URL")
        or file_env.get("NEXT_PUBLIC_SUPABASE_URL")
        or ""
    ).strip().rstrip("/")
    service_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or file_env.get("SUPABASE_SERVICE_ROLE_KEY")
        or ""
    ).strip()
    return url, service_key


VALID_ROLES = {"admin", "asm", "store_manager"}


def _normalize_role(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in VALID_ROLES:
        return val
    return "store_manager"


def _sanitize_pages(pages: Any, role: str) -> List[str]:
    if role == "admin":
        return list(ALL_PAGES)
    if not isinstance(pages, list):
        return ["forms", "tasks", "reports", "create-report"]
    seen: List[str] = []
    for p in pages:
        if isinstance(p, str) and p in ALL_PAGES and p not in seen:
            seen.append(p)
    return seen


def _make_initials(name: str) -> str:
    parts = [p for p in name.strip().split() if p]
    if not parts:
        return "TM"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def _normalize_whatsapp_number(raw: Any) -> str:
    digits = re.sub(r"\D+", "", str(raw or ""))
    if not digits:
        return ""
    if len(digits) == 10:
        return "91" + digits
    if len(digits) == 11 and digits.startswith("0"):
        return "91" + digits[1:]
    if len(digits) < 10 or len(digits) > 15:
        return ""
    return digits


app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024  # 5 MB hard request limit

_RATE_LIMIT_LOCK = threading.Lock()
_RATE_BUCKETS: Dict[str, Deque[float]] = {}


def _get_client_ip() -> str:
    xff = request.headers.get("X-Forwarded-For", "")
    if xff:
        return xff.split(",")[0].strip()[:64]
    return (request.remote_addr or "unknown")[:64]


def _check_rate_limit(bucket_key: str, max_requests: int, window_seconds: int) -> Optional[int]:
    now = time.monotonic()
    cutoff = now - window_seconds
    with _RATE_LIMIT_LOCK:
        dq = _RATE_BUCKETS.get(bucket_key)
        if dq is None:
            dq = deque()
            _RATE_BUCKETS[bucket_key] = dq
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= max_requests:
            retry_after = max(1, int(dq[0] + window_seconds - now) + 1)
            return retry_after
        dq.append(now)
    return None


@app.before_request
def enforce_api_rate_limits() -> Optional[Tuple[Response, int]]:
    path = request.path or ""
    if not path.startswith("/api/") or path == "/api/health":
        return None
    max_len = app.config.get("MAX_CONTENT_LENGTH") or 0
    if max_len and request.content_length and request.content_length > max_len:
        return jsonify({"error": "Request payload is too large (max 5 MB)."}), 413
    ip = _get_client_ip()
    if path.startswith("/api/admin/"):
        bucket, limit, win = f"admin:{ip}", 30, 60
    elif path.startswith("/api/public/task/") and path.endswith("/submit"):
        bucket, limit, win = f"pub_sub:{ip}", 20, 60
    elif path.startswith("/api/public/"):
        bucket, limit, win = f"pub:{ip}", 40, 60
    elif path == "/api/scorecard/ping":
        bucket, limit, win = f"ping:{ip}", 30, 60
    else:
        bucket, limit, win = f"api:{ip}", 120, 60
    retry_after = _check_rate_limit(bucket, limit, win)
    if retry_after is not None:
        resp = make_response(
            jsonify({"error": "Too many requests. Please wait a moment and try again."}),
            429,
        )
        resp.headers["Retry-After"] = str(retry_after)
        return resp, 429
    return None


@app.after_request
def add_security_headers(response: Response) -> Response:
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    if (request.path or "").startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(413)
def handle_payload_too_large(_err: Any) -> Tuple[Response, int]:
    return jsonify({"error": "Request payload is too large (max 5 MB)."}), 413


@app.errorhandler(404)
def handle_not_found(err: Any) -> Any:
    if (request.path or "").startswith("/api/"):
        return jsonify({"error": "Endpoint not found."}), 404
    not_found = APP_DIR / "404.html"
    if not_found.is_file():
        return make_response(send_from_directory(APP_DIR, "404.html"), 404)
    return make_response("Not Found", 404)


@app.errorhandler(405)
def handle_method_not_allowed(_err: Any) -> Tuple[Response, int]:
    return jsonify({"error": "Method not allowed."}), 405


@app.errorhandler(Exception)
def handle_unexpected_error(err: Exception) -> Tuple[Response, int]:
    if isinstance(err, requests.Timeout):
        return jsonify({"error": "Upstream service timed out. Please try again."}), 504
    if isinstance(err, requests.RequestException):
        return jsonify({"error": "Unable to reach backend service. Please try again."}), 502
    if (request.path or "").startswith("/api/"):
        return jsonify({"error": "An unexpected server error occurred. Please try again."}), 500
    return make_response("Internal Server Error", 500)


def _get_public_supabase_config() -> Tuple[str, str]:
    file_env = _load_env_file(ROOT_ENV_LOCAL)
    url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or file_env.get("SUPABASE_URL")
        or file_env.get("NEXT_PUBLIC_SUPABASE_URL")
        or ""
    ).strip().rstrip("/")
    pub_key = (
        os.environ.get("SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
        or file_env.get("SUPABASE_PUBLISHABLE_KEY")
        or file_env.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
        or ""
    ).strip()
    _, service_key = _get_supabase_config()
    if pub_key.startswith("sb_secret_") or (service_key and pub_key == service_key):
        pub_key = ""
    return url, pub_key


@app.get("/env.js")
def serve_env_js() -> Response:
    local_env_js = APP_DIR / "env.js"
    if local_env_js.is_file():
        resp = make_response(send_from_directory(APP_DIR, "env.js"))
        resp.headers["Cache-Control"] = "no-store"
        return resp

    url, pub_key = _get_public_supabase_config()
    payload = json.dumps({"SUPABASE_URL": url, "SUPABASE_PUBLISHABLE_KEY": pub_key})
    resp = make_response(f"window.__APP_ENV__ = {payload};\n", 200)
    resp.headers["Content-Type"] = "application/javascript; charset=utf-8"
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/health")
def health() -> Response:
    return jsonify({"status": "ok", "service": "team-operations-portal", "backend": "flask"})


@app.post("/api/admin/users")
def admin_users() -> Tuple[Response, int]:
    supabase_url, service_key = _get_supabase_config()
    if not supabase_url or not service_key:
        return jsonify({"error": "Server admin credentials are not configured."}), 500

    auth_header = request.headers.get("Authorization", "")
    token = re.sub(r"^Bearer\s+", "", auth_header, flags=re.IGNORECASE).strip()
    if not token:
        return jsonify({"error": "Unauthorized"}), 401

    admin_headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    # Verify caller JWT & admin role
    user_res = requests.get(
        f"{supabase_url}/auth/v1/user",
        headers={"apikey": service_key, "Authorization": f"Bearer {token}"},
        timeout=10,
    )
    if not user_res.ok:
        return jsonify({"error": "Unauthorized"}), 401

    caller = user_res.json() or {}
    caller_id = caller.get("id", "")
    if not caller_id:
        return jsonify({"error": "Unauthorized"}), 401

    prof_res = requests.get(
        f"{supabase_url}/rest/v1/profiles",
        params={"id": f"eq.{caller_id}", "select": "role"},
        headers=admin_headers,
        timeout=10,
    )
    prof_rows = prof_res.json() if prof_res.ok else []
    if not prof_rows or prof_rows[0].get("role") != "admin":
        return jsonify({"error": "Admin access required"}), 403

    body = request.get_json(silent=True) or {}
    action = str(body.get("action") or "").strip()

    if action == "create":
        name = str(body.get("name") or "").strip()
        email = str(body.get("email") or "").strip().lower()
        password = str(body.get("password") or "")
        role = _normalize_role(body.get("role"))
        allowed_pages = _sanitize_pages(body.get("allowed_pages"), role)
        whatsapp_number = _normalize_whatsapp_number(body.get("whatsapp_number"))

        if len(name) < 2 or len(name) > 80:
            return jsonify({"error": "Name must be between 2 and 80 characters."}), 400
        if not EMAIL_RE.match(email):
            return jsonify({"error": "Please enter a valid email address."}), 400
        if len(password) < 8 or len(password) > 128:
            return jsonify({"error": "Password must be at least 8 characters."}), 400

        create_res = requests.post(
            f"{supabase_url}/auth/v1/admin/users",
            headers=admin_headers,
            json={
                "email": email,
                "password": password,
                "email_confirm": True,
                "user_metadata": {"name": name},
            },
            timeout=10,
        )
        created = create_res.json() if create_res.content else {}
        new_id: Optional[str] = created.get("id")
        if not create_res.ok or not new_id:
            msg = str(created.get("msg") or created.get("message") or "").lower()
            err_text = "An account with this email already exists." if "already" in msg else "Could not create user."
            return jsonify({"error": err_text}), 400

        profile_row = {
            "id": new_id,
            "name": name,
            "email": email,
            "role": role,
            "initials": _make_initials(name),
            "allowed_pages": allowed_pages,
            "whatsapp_number": whatsapp_number or None,
        }
        upsert_res = requests.post(
            f"{supabase_url}/rest/v1/profiles",
            params={"on_conflict": "id"},
            headers={**admin_headers, "Prefer": "resolution=merge-duplicates,return=representation"},
            json=profile_row,
            timeout=10,
        )
        if not upsert_res.ok and "whatsapp_number" in (upsert_res.text or ""):
            profile_row.pop("whatsapp_number", None)
            upsert_res = requests.post(
                f"{supabase_url}/rest/v1/profiles",
                params={"on_conflict": "id"},
                headers={**admin_headers, "Prefer": "resolution=merge-duplicates,return=representation"},
                json=profile_row,
                timeout=10,
            )
        if not upsert_res.ok:
            requests.delete(f"{supabase_url}/auth/v1/admin/users/{new_id}", headers=admin_headers, timeout=10)
            return jsonify({"error": "Could not save user profile."}), 500
        return jsonify({"user": profile_row}), 201

    if action == "update":
        user_id = str(body.get("id") or "").strip()
        if not _is_valid_uuid(user_id):
            return jsonify({"error": "Valid User ID is required."}), 400
        role = _normalize_role(body.get("role"))
        name = str(body.get("name") or "").strip()
        password = str(body.get("password") or "")
        allowed_pages = _sanitize_pages(body.get("allowed_pages"), role)
        has_wa_field = "whatsapp_number" in body
        whatsapp_number = _normalize_whatsapp_number(body.get("whatsapp_number")) if has_wa_field else ""

        if user_id == caller_id and role != "admin":
            return jsonify({"error": "You cannot remove admin role from your own account."}), 400
        if len(name) < 2 or len(name) > 80:
            return jsonify({"error": "Name must be between 2 and 80 characters."}), 400

        if password:
            if len(password) < 8 or len(password) > 128:
                return jsonify({"error": "Password must be at least 8 characters."}), 400
            pw_res = requests.put(
                f"{supabase_url}/auth/v1/admin/users/{user_id}",
                headers=admin_headers,
                json={"password": password, "user_metadata": {"name": name}},
                timeout=10,
            )
            if not pw_res.ok:
                return jsonify({"error": "Could not update password."}), 400

        patch_payload: Dict[str, Any] = {
            "name": name,
            "initials": _make_initials(name),
            "role": role,
            "allowed_pages": allowed_pages,
        }
        if has_wa_field:
            patch_payload["whatsapp_number"] = whatsapp_number or None
        upd_res = requests.patch(
            f"{supabase_url}/rest/v1/profiles",
            params={"id": f"eq.{user_id}"},
            headers={**admin_headers, "Prefer": "return=representation"},
            json=patch_payload,
            timeout=10,
        )
        if not upd_res.ok and "whatsapp_number" in (upd_res.text or ""):
            patch_payload.pop("whatsapp_number", None)
            upd_res = requests.patch(
                f"{supabase_url}/rest/v1/profiles",
                params={"id": f"eq.{user_id}"},
                headers={**admin_headers, "Prefer": "return=representation"},
                json=patch_payload,
                timeout=10,
            )
        rows = upd_res.json() if upd_res.ok else []
        if not upd_res.ok or not rows:
            return jsonify({"error": "Could not update user profile."}), 500
        return jsonify({"user": rows[0]}), 200

    if action == "bulk_update_access":
        allowed_pages = _sanitize_pages(body.get("allowed_pages"), "store_manager")
        upd_res = requests.patch(
            f"{supabase_url}/rest/v1/profiles",
            params={"role": "in.(store_manager,member)"},
            headers={**admin_headers, "Prefer": "return=representation"},
            json={"allowed_pages": allowed_pages},
            timeout=10,
        )
        rows = upd_res.json() if upd_res.ok else []
        if not upd_res.ok:
            return jsonify({"error": "Could not update member permissions."}), 500
        return jsonify({"users": rows, "count": len(rows)}), 200

    if action == "bulk_update_whatsapp":
        raw_text = str(body.get("raw_text") or "").strip()
        if not raw_text:
            return jsonify({"error": "Paste at least one Store Name and WhatsApp number."}), 400

        p_res = requests.get(
            f"{supabase_url}/rest/v1/profiles",
            params={"role": "in.(store_manager,member)", "select": "id,name"},
            headers=admin_headers,
            timeout=10,
        )
        stores = p_res.json() if p_res.ok and p_res.content else []

        def _norm_key(s: str) -> str:
            return re.sub(r"[^a-z0-9]+", "", (s or "").lower())

        by_exact = {str(s.get("name") or "").strip().lower(): s for s in stores if s.get("id")}
        by_norm = {_norm_key(s.get("name") or ""): s for s in stores if s.get("id")}

        updated_count = 0
        unmatched: List[str] = []
        for line in raw_text.splitlines():
            clean_line = line.strip()
            if not clean_line:
                continue
            m = re.match(r"^(.*?)[\t,;:|]+\s*([+\d\s\-()]{10,})$", clean_line)
            if not m:
                m = re.match(r"^(.*?)\s+([+\d\-()]{10,})$", clean_line)
            if not m:
                unmatched.append(clean_line)
                continue
            store_label = m.group(1).strip()
            phone = _normalize_whatsapp_number(m.group(2))
            if not store_label or not phone:
                unmatched.append(clean_line)
                continue

            matched = by_exact.get(store_label.lower()) or by_norm.get(_norm_key(store_label))
            if not matched:
                nk = _norm_key(store_label)
                for cand_norm, cand_row in by_norm.items():
                    if nk and (nk in cand_norm or cand_norm in nk):
                        matched = cand_row
                        break
            if not matched:
                unmatched.append(store_label)
                continue

            patch_res = requests.patch(
                f"{supabase_url}/rest/v1/profiles",
                params={"id": f"eq.{matched['id']}"},
                headers=admin_headers,
                json={"whatsapp_number": phone},
                timeout=10,
            )
            if not patch_res.ok:
                if "whatsapp_number" in (patch_res.text or ""):
                    return jsonify({"error": "Missing whatsapp_number column in profiles table. Run the SQL migration first."}), 400
                unmatched.append(store_label)
            else:
                updated_count += 1

        return jsonify({"updated_count": updated_count, "unmatched": unmatched}), 200

    if action == "delete":
        user_id = str(body.get("id") or "").strip()
        if not _is_valid_uuid(user_id):
            return jsonify({"error": "Valid User ID is required."}), 400
        if user_id == caller_id:
            return jsonify({"error": "You cannot delete your own account."}), 400

        requests.delete(
            f"{supabase_url}/rest/v1/profiles",
            params={"id": f"eq.{user_id}"},
            headers=admin_headers,
            timeout=10,
        )
        del_res = requests.delete(
            f"{supabase_url}/auth/v1/admin/users/{user_id}",
            headers=admin_headers,
            timeout=10,
        )
        if not del_res.ok:
            return jsonify({"error": "Could not delete auth user."}), 500
        return jsonify({"deleted": True}), 200

    return jsonify({"error": "Unsupported action."}), 400


def _summarize_user_agent(ua: str) -> str:
    s = (ua or "").lower()
    os_name = "Unknown OS"
    if "android" in s:
        os_name = "Android"
    elif "iphone" in s or "ipad" in s or "ios" in s:
        os_name = "iOS"
    elif "windows" in s:
        os_name = "Windows"
    elif "mac os" in s or "macintosh" in s:
        os_name = "macOS"
    elif "linux" in s:
        os_name = "Linux"

    browser = "Browser"
    if "edg/" in s or "edga/" in s:
        browser = "Edge"
    elif "chrome/" in s or "crios/" in s:
        browser = "Chrome"
    elif "safari/" in s and "chrome/" not in s:
        browser = "Safari"
    elif "firefox/" in s:
        browser = "Firefox"
    return f"{os_name} • {browser}"


@app.post("/api/auth/login-log")
def record_user_login_log() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    _, service_key = _get_supabase_config()
    if not service_key:
        return jsonify({"logged": False}), 200
    db_headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    p_res = requests.get(
        f"{ctx['url']}/rest/v1/profiles",
        params={"id": f"eq.{ctx['caller_id']}", "select": "name,email", "limit": "1"},
        headers=db_headers,
        timeout=8,
    )
    profs = p_res.json() if p_res.ok and p_res.content else []
    user_name = (profs[0].get("name") if profs else None) or "User"
    user_email = (profs[0].get("email") if profs else None) or ""

    body = request.get_json(silent=True) or {}
    is_pwa = bool(body.get("is_pwa"))
    raw_ua = str(request.headers.get("User-Agent") or "")[:200]
    stored_ua = ("[PWA App] " + raw_ua)[:220] if is_pwa else raw_ua[:220]

    now_utc = datetime.now(timezone.utc)
    try:
        requests.post(
            f"{ctx['url']}/rest/v1/user_login_logs",
            headers=db_headers,
            json={
                "user_id": ctx["caller_id"],
                "user_name": str(user_name)[:120],
                "user_email": str(user_email)[:254],
                "ip_address": _get_client_ip(),
                "user_agent": stored_ua,
                "logged_in_at": now_utc.isoformat(),
            },
            timeout=8,
        )
        cutoff_iso = (now_utc - timedelta(hours=48)).isoformat()
        requests.delete(
            f"{ctx['url']}/rest/v1/user_login_logs",
            params={"logged_in_at": f"lt.{cutoff_iso}"},
            headers=db_headers,
            timeout=5,
        )
    except Exception:
        pass
    return jsonify({"logged": True}), 200


@app.get("/api/admin/users/<user_id>/login-logs")
def admin_get_user_login_logs(user_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(user_id):
        return jsonify({"error": "Invalid user ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    _, service_key = _get_supabase_config()
    if not service_key:
        return jsonify({"error": "Server admin credentials are not configured."}), 500
    db_headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    last_sign_in_raw = None
    last_sign_in_ist = None
    try:
        auth_res = requests.get(
            f"{ctx['url']}/auth/v1/admin/users/{user_id}",
            headers=db_headers,
            timeout=8,
        )
        if auth_res.ok and auth_res.content:
            u_obj = auth_res.json() or {}
            last_sign_in_raw = u_obj.get("last_sign_in_at")
            if last_sign_in_raw:
                dt_obj = datetime.fromisoformat(str(last_sign_in_raw).replace("Z", "+00:00")).astimezone(IST)
                last_sign_in_ist = dt_obj.strftime("%d %b %Y, %I:%M %p IST")
    except Exception:
        pass

    logs_out: List[Dict[str, Any]] = []
    try:
        cutoff_iso = (datetime.now(timezone.utc) - timedelta(hours=48)).isoformat()
        requests.delete(
            f"{ctx['url']}/rest/v1/user_login_logs",
            params={"logged_in_at": f"lt.{cutoff_iso}"},
            headers=db_headers,
            timeout=5,
        )
        l_res = requests.get(
            f"{ctx['url']}/rest/v1/user_login_logs",
            params={
                "user_id": f"eq.{user_id}",
                "logged_in_at": f"gte.{cutoff_iso}",
                "select": "id,ip_address,user_agent,logged_in_at",
                "order": "logged_in_at.desc",
                "limit": "30",
            },
            headers=db_headers,
            timeout=10,
        )
        if l_res.ok and l_res.content:
            for row in l_res.json():
                ts = str(row.get("logged_in_at") or "")
                ts_ist = ts
                try:
                    dt_l = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(IST)
                    ts_ist = dt_l.strftime("%d %b %Y, %I:%M %p")
                except Exception:
                    pass
                ua_val = row.get("user_agent") or ""
                is_pwa = ua_val.startswith("[PWA App] ")
                clean_ua = ua_val[10:] if is_pwa else ua_val
                logs_out.append({
                    "id": row.get("id"),
                    "logged_in_at": ts,
                    "logged_in_ist": ts_ist,
                    "ip_address": row.get("ip_address") or "Unknown",
                    "is_pwa": is_pwa,
                    "device": _summarize_user_agent(clean_ua),
                })
    except Exception:
        pass

    return jsonify({
        "user_id": user_id,
        "last_sign_in_at": last_sign_in_raw,
        "last_sign_in_ist": last_sign_in_ist,
        "logs": logs_out,
    }), 200


@app.get("/api/admin/app-installs")
def admin_get_app_installs() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    _, service_key = _get_supabase_config()
    if not service_key:
        return jsonify({"app_user_ids": []}), 200
    db_headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }
    cutoff_iso = (datetime.now(timezone.utc) - timedelta(hours=48)).isoformat()
    app_ids: List[str] = []
    try:
        res = requests.get(
            f"{ctx['url']}/rest/v1/user_login_logs",
            params={
                "logged_in_at": f"gte.{cutoff_iso}",
                "user_agent": "like.[PWA App]*",
                "select": "user_id",
            },
            headers=db_headers,
            timeout=10,
        )
        if res.ok and res.content:
            seen = set()
            for r in res.json():
                uid = r.get("user_id")
                if uid and uid not in seen:
                    seen.add(uid)
                    app_ids.append(uid)
    except Exception:
        pass
    return jsonify({"app_user_ids": app_ids}), 200


def _verify_forms_caller(allowed_roles: Tuple[str, ...]) -> Tuple[Optional[Dict[str, Any]], Optional[Tuple[Response, int]]]:
    supabase_url, pub_key = _get_public_supabase_config()
    _, service_key = _get_supabase_config()
    api_key = pub_key or service_key
    if not supabase_url or not api_key:
        return None, (jsonify({"error": "Server Supabase configuration missing."}), 500)

    auth_header = request.headers.get("Authorization", "")
    token = re.sub(r"^Bearer\s+", "", auth_header, flags=re.IGNORECASE).strip()
    if not token:
        return None, (jsonify({"error": "Unauthorized"}), 401)

    user_headers = {
        "apikey": api_key,
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    cache_key = f"auth:{token[-24:]}"
    cached_auth = _cache_get(cache_key)
    if cached_auth:
        caller_id, role = cached_auth
    else:
        user_res = _HTTP_SESSION.get(f"{supabase_url}/auth/v1/user", headers=user_headers, timeout=10)
        if not user_res.ok:
            return None, (jsonify({"error": "Unauthorized"}), 401)

        caller = user_res.json() or {}
        caller_id = caller.get("id", "")
        if not caller_id:
            return None, (jsonify({"error": "Unauthorized"}), 401)

        prof_res = _HTTP_SESSION.get(
            f"{supabase_url}/rest/v1/profiles",
            params={"id": f"eq.{caller_id}", "select": "id,name,email,role"},
            headers=user_headers,
            timeout=10,
        )
        prof_rows = prof_res.json() if prof_res.ok else []
        role = _normalize_role(prof_rows[0].get("role")) if prof_rows else "store_manager"
        _cache_set(cache_key, (caller_id, role), 12.0)

    if role not in allowed_roles:
        return None, (jsonify({"error": "Admin or Area Sales Manager access required."}), 403)

    return {
        "url": supabase_url,
        "headers": user_headers,
        "caller_id": caller_id,
        "role": role,
    }, None


def _load_form_bundle(ctx: Dict[str, Any], form_id: str) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    url = ctx["url"]
    headers = ctx["headers"]

    def _fetch_form() -> Any:
        return _HTTP_SESSION.get(
            f"{url}/rest/v1/forms",
            params={"id": f"eq.{form_id}", "select": "id,title,subtitle,created_at,updated_at"},
            headers=headers,
            timeout=10,
        )

    def _fetch_questions() -> Any:
        return _HTTP_SESSION.get(
            f"{url}/rest/v1/form_questions",
            params={"form_id": f"eq.{form_id}", "select": "id,form_id,position,label,type,options,required", "order": "position.asc"},
            headers=headers,
            timeout=10,
        )

    def _fetch_tasks() -> Any:
        r = _HTTP_SESSION.get(
            f"{url}/rest/v1/tasks",
            params={"form_id": f"eq.{form_id}", "select": "id,form_id,assignee_id,due_date,status,completed_at,created_at,public_token", "order": "created_at.desc"},
            headers=headers,
            timeout=10,
        )
        if not r.ok:
            r = _HTTP_SESSION.get(
                f"{url}/rest/v1/tasks",
                params={"form_id": f"eq.{form_id}", "select": "id,form_id,assignee_id,due_date,status,completed_at,created_at", "order": "created_at.desc"},
                headers=headers,
                timeout=10,
            )
        return r

    def _fetch_subs() -> Any:
        return _HTTP_SESSION.get(
            f"{url}/rest/v1/form_submissions",
            params={"form_id": f"eq.{form_id}", "select": "id,form_id,task_id,submitted_by,answers,submitted_at", "order": "submitted_at.desc"},
            headers=headers,
            timeout=10,
        )

    def _fetch_profiles() -> Any:
        return _HTTP_SESSION.get(
            f"{url}/rest/v1/profiles",
            params={"select": "id,name,email,role,initials", "order": "name.asc"},
            headers=headers,
            timeout=10,
        )

    f_fut = _EXECUTOR.submit(_fetch_form)
    q_fut = _EXECUTOR.submit(_fetch_questions)
    t_fut = _EXECUTOR.submit(_fetch_tasks)
    s_fut = _EXECUTOR.submit(_fetch_subs)
    p_fut = _EXECUTOR.submit(_fetch_profiles)

    form_res = f_fut.result()
    form_rows = form_res.json() if form_res.ok else []
    if not form_rows:
        return None, [], [], [], {}

    q_res = q_fut.result()
    raw_questions = q_res.json() if q_res.ok else []
    questions = [q for q in raw_questions if q.get("position", 0) >= 0 and q.get("label") != "__form_settings__"]

    t_res = t_fut.result()
    tasks = t_res.json() if t_res.ok else []

    s_res = s_fut.result()
    submissions = s_res.json() if s_res.ok else []

    p_res = p_fut.result()
    profiles = p_res.json() if p_res.ok else []
    by_id = {p["id"]: p for p in profiles if p.get("id")}
    return form_rows[0], questions, tasks, submissions, by_id


@app.get("/api/forms/<form_id>/tracker")
def form_tracker(form_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    form_row, _, tasks, submissions, by_id = _load_form_bundle(ctx, form_id)
    if not form_row:
        return jsonify({"error": "Form not found."}), 404

    sub_by_task = {s["task_id"]: s for s in submissions if s.get("task_id")}
    sub_by_user: Dict[str, Dict[str, Any]] = {}
    for s in submissions:
        uid = s.get("submitted_by")
        if uid and uid not in sub_by_user:
            sub_by_user[uid] = s

    enriched = []
    completed_count = 0
    for t in tasks:
        uid = t.get("assignee_id") or ""
        prof = by_id.get(uid, {})
        sub = sub_by_task.get(t.get("id")) or sub_by_user.get(uid)
        is_done = t.get("status") == "Completed"
        if is_done:
            completed_count += 1
        pub_tok = t.get("public_token") or ""
        if not pub_tok and t.get("id"):
            new_tok = secrets.token_urlsafe(12)
            patch_res = requests.patch(
                f"{ctx['url']}/rest/v1/tasks",
                params={"id": f"eq.{t['id']}"},
                headers=ctx["headers"],
                json={"public_token": new_tok},
                timeout=10,
            )
            if patch_res.ok:
                pub_tok = new_tok
        enriched.append({
            "id": t.get("id"),
            "form_id": form_id,
            "assignee_id": uid,
            "store_name": prof.get("name") or "Unassigned",
            "email": prof.get("email") or "",
            "due_date": t.get("due_date") or "",
            "status": t.get("status") or "Pending",
            "public_token": pub_tok,
            "completed_at": t.get("completed_at") or (sub.get("submitted_at") if is_done and sub else None),
            "created_at": t.get("created_at"),
        })

    enriched.sort(key=lambda item: (item.get("store_name") or "").lower())
    total = len(enriched)
    pct = round((completed_count / total) * 100) if total > 0 else 0
    return jsonify({
        "form": form_row,
        "total_assigned": total,
        "completed_count": completed_count,
        "pending_count": max(0, total - completed_count),
        "completion_pct": pct,
        "tasks": enriched,
    }), 200


@app.post("/api/forms/<form_id>/assign")
def assign_form_tasks(form_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    due_date = str(body.get("due_date") or "").strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}", due_date):
        return jsonify({"error": "Valid due_date (YYYY-MM-DD) is required."}), 400
    due_date_only = due_date[:10]
    try:
        datetime.strptime(due_date_only, "%Y-%m-%d")
    except ValueError:
        return jsonify({"error": "Invalid due_date calendar date."}), 400

    assign_all = bool(body.get("assign_all"))
    assignee_ids = body.get("assignee_ids") if isinstance(body.get("assignee_ids"), list) else []

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )

    if assign_all:
        p_res = requests.get(
            f"{ctx['url']}/rest/v1/profiles",
            params={"role": "in.(store_manager,member)", "select": "id", "order": "name.asc"},
            headers=db_headers,
            timeout=10,
        )
        rows = p_res.json() if p_res.ok else []
        assignee_ids = [r["id"] for r in rows if r.get("id")]

    clean_ids: List[str] = []
    for uid in assignee_ids:
        s = str(uid or "").strip()
        if _is_valid_uuid(s) and s not in clean_ids:
            clean_ids.append(s)

    if not clean_ids:
        return jsonify({"error": "Select at least one Store Manager to assign."}), 400

    payload = [
        {
            "form_id": form_id,
            "assignee_id": uid,
            "assigned_by": ctx["caller_id"],
            "due_date": due_date_only,
            "status": "Pending",
            "public_token": secrets.token_urlsafe(12),
        }
        for uid in clean_ids
    ]

    ins_res = requests.post(
        f"{ctx['url']}/rest/v1/tasks",
        headers={**db_headers, "Prefer": "return=representation"},
        json=payload,
        timeout=10,
    )
    if not ins_res.ok and "public_token" in (ins_res.text or ""):
        fallback_payload = [{k: v for k, v in row.items() if k != "public_token"} for row in payload]
        ins_res = requests.post(
            f"{ctx['url']}/rest/v1/tasks",
            headers={**db_headers, "Prefer": "return=representation"},
            json=fallback_payload,
            timeout=10,
        )
    if not ins_res.ok:
        return jsonify({"error": "Could not assign tasks."}), 500
    inserted = ins_res.json() if ins_res.content else []

    # Auto-create 'task' notifications & dispatch Web Push for each assigned Store Manager
    try:
        _, svc_key = _get_supabase_config()
        if svc_key and inserted:
            svc_headers = {
                "apikey": svc_key,
                "Authorization": f"Bearer {svc_key}",
                "Content-Type": "application/json",
            }
            f_res = requests.get(
                f"{ctx['url']}/rest/v1/forms",
                params={"id": f"eq.{form_id}", "select": "title", "limit": "1"},
                headers=svc_headers,
                timeout=8,
            )
            f_rows = f_res.json() if f_res.ok and f_res.content else []
            form_title = (f_rows[0].get("title") if f_rows else None) or "Assigned Form"
            fs_res = _HTTP_SESSION.get(
                f"{ctx['url']}/rest/v1/form_questions",
                params={"form_id": f"eq.{form_id}", "label": "eq.__form_settings__", "select": "options", "limit": "1"},
                headers=svc_headers,
                timeout=8,
            )
            fs_rows = fs_res.json() if fs_res.ok and fs_res.content else []
            prio = "P1"
            if fs_rows:
                rm = fs_rows[0].get("options")[0] if isinstance(fs_rows[0].get("options"), list) and fs_rows[0].get("options") else fs_rows[0].get("options")
                if isinstance(rm, str) and rm.startswith("__meta__:"):
                    try:
                        rm = json.loads(rm[9:])
                    except Exception:
                        rm = None
                if isinstance(rm, dict) and rm.get("priority") == "P2":
                    prio = "P2"
            notif_title = f"New {prio} Task Assigned"
            notif_msg = f"New {prio} task assigned: {form_title} (Due: {due_date_only})"
            notif_rows = [
                {
                    "title": notif_title,
                    "message": notif_msg,
                    "style": "task",
                    "target_role": "specific_user",
                    "target_user_id": t.get("assignee_id"),
                    "linked_task_id": t.get("id"),
                    "is_active": True,
                    "send_push": True,
                }
                for t in inserted
                if t.get("assignee_id")
            ]
            if notif_rows:
                requests.post(
                    f"{ctx['url']}/rest/v1/notifications",
                    headers=svc_headers,
                    json=notif_rows,
                    timeout=8,
                )
                _cleanup_old_notifications(ctx["url"], svc_headers)
                _dispatch_push_for_users(
                    ctx["url"],
                    svc_headers,
                    [t.get("assignee_id") for t in inserted if t.get("assignee_id")],
                    notif_title,
                    notif_msg,
                    "/tasks",
                )
    except Exception:
        pass

    return jsonify({"assigned_count": len(inserted), "tasks": inserted}), 201


def _build_filtered_responses(ctx: Dict[str, Any], form_id: str) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
    form_row, questions, tasks, submissions, by_id = _load_form_bundle(ctx, form_id)
    if not form_row:
        return None, [], [], {}

    task_by_id = {t["id"]: t for t in tasks if t.get("id")}
    store_filter = str(request.args.get("store") or "").strip().lower()
    date_from = str(request.args.get("from") or "").strip()
    date_to = str(request.args.get("to") or "").strip()

    filtered_rows: List[Dict[str, Any]] = []
    for s in submissions:
        uid = s.get("submitted_by") or ""
        prof = by_id.get(uid, {})
        store_name = prof.get("name") or "Unknown Store"
        submitted_at = str(s.get("submitted_at") or "")
        day_part = submitted_at[:10]

        if store_filter and store_filter not in store_name.lower():
            continue
        if date_from and day_part and day_part < date_from:
            continue
        if date_to and day_part and day_part > date_to:
            continue

        task_row = task_by_id.get(s.get("task_id") or "")
        filtered_rows.append({
            "submission_id": s.get("id"),
            "store_name": store_name,
            "email": prof.get("email") or "",
            "submitted_at": submitted_at,
            "task_status": task_row.get("status") if task_row else "Submitted",
            "answers": s.get("answers") if isinstance(s.get("answers"), dict) else {},
        })

    filtered_rows.sort(key=lambda item: (item.get("store_name") or "").lower())

    # Aggregated summary for choice questions
    summary: Dict[str, Any] = {}
    total_resp = len(filtered_rows)
    for q in questions:
        q_id = q.get("id")
        q_type = q.get("type")
        raw_opts = q.get("options")
        if isinstance(raw_opts, dict):
            q_type = raw_opts.get("fieldType") or q_type
        if q_type not in ("Dropdown", "Multiple Choice", "Checkboxes"):
            continue
        counts: Dict[str, int] = {}
        for row in filtered_rows:
            ans = row["answers"].get(q_id)
            if isinstance(ans, list):
                for item in ans:
                    k = str(item or "").strip()
                    if k:
                        counts[k] = counts.get(k, 0) + 1
            elif ans is not None and str(ans).strip():
                k = str(ans).strip()
                counts[k] = counts.get(k, 0) + 1
        summary[q_id] = {
            "label": q.get("label"),
            "type": q_type,
            "total": total_resp,
            "options": [
                {
                    "label": opt_label,
                    "count": cnt,
                    "pct": round((cnt / total_resp) * 100) if total_resp > 0 else 0,
                }
                for opt_label, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
            ],
        }

    return form_row, questions, filtered_rows, summary


@app.get("/api/tasks/my-pending")
def get_my_pending_tasks() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    res = requests.get(
        f"{ctx['url']}/rest/v1/tasks",
        params={
            "assignee_id": f"eq.{ctx['caller_id']}",
            "status": "eq.Pending",
            "select": "id,form_id,assignee_id,due_date,status,completed_at,created_at",
            "order": "due_date.asc",
        },
        headers=ctx["headers"],
        timeout=10,
    )
    if not res.ok:
        return jsonify({"error": "Could not load pending tasks."}), 500
    rows = res.json() if res.content else []

    # Attach form priority (P1 / P2) directly from __form_settings__ so client gating is always accurate
    form_ids = list({str(r.get("form_id") or "") for r in rows if r.get("form_id")})
    prio_by_form: Dict[str, str] = {}
    if form_ids:
        _, svc_key = _get_supabase_config()
        q_headers = (
            {"apikey": svc_key, "Authorization": f"Bearer {svc_key}", "Content-Type": "application/json"}
            if svc_key else ctx["headers"]
        )
        q_res = requests.get(
            f"{ctx['url']}/rest/v1/form_questions",
            params={
                "form_id": f"in.({','.join(form_ids)})",
                "label": "eq.__form_settings__",
                "select": "form_id,options",
            },
            headers=q_headers,
            timeout=10,
        )
        if q_res.ok and q_res.content:
            for qrow in (q_res.json() or []):
                fid = str(qrow.get("form_id") or "")
                opts = qrow.get("options")
                raw_meta = opts[0] if isinstance(opts, list) and opts else opts
                if isinstance(raw_meta, str) and raw_meta.startswith("__meta__:"):
                    try:
                        rm = json.loads(raw_meta[9:])
                        if isinstance(rm, dict) and rm.get("priority") == "P2":
                            prio_by_form[fid] = "P2"
                    except Exception:
                        pass

    for r in rows:
        fid = str(r.get("form_id") or "")
        r["priority"] = prio_by_form.get(fid, "P1")

    return jsonify({"count": len(rows), "tasks": rows}), 200


def _normalize_pk_value(val: Any) -> str:
    s = str(val or "").strip().lower()
    if not s:
        return ""
    if re.match(r"^[+\d\s\-().]+$", s):
        digits = re.sub(r"\D+", "", s)
        if len(digits) >= 10:
            return digits[-10:]
    return s


def _parse_qmeta_flags(raw_opts: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    if isinstance(raw_opts, list):
        for item in raw_opts:
            if isinstance(item, str) and item.startswith("__qmeta__:"):
                try:
                    qm = json.loads(item[10:])
                    if isinstance(qm, dict):
                        out.update(qm)
                except Exception:
                    pass
    elif isinstance(raw_opts, dict):
        out.update(raw_opts)
    return out


def _check_duplicate_submission(
    supabase_url: str,
    db_headers: Dict[str, str],
    form_id: str,
    answers: Dict[str, Any],
) -> Optional[Tuple[Response, int]]:
    q_res = _HTTP_SESSION.get(
        f"{supabase_url}/rest/v1/form_questions",
        params={"form_id": f"eq.{form_id}", "select": "id,position,label,type,options"},
        headers=db_headers,
        timeout=10,
    )
    q_rows = q_res.json() if q_res.ok and q_res.content else []

    allow_duplicates = True
    pk_field_id: Optional[str] = None
    pk_label = "Field"
    name_field_id: Optional[str] = None
    auto_name_field_id: Optional[str] = None

    for q in q_rows:
        if q.get("position") == -1 or q.get("label") == "__form_settings__":
            raw_meta = q.get("options")[0] if isinstance(q.get("options"), list) and q.get("options") else q.get("options")
            if isinstance(raw_meta, str) and raw_meta.startswith("__meta__:"):
                try:
                    raw_meta = json.loads(raw_meta[9:])
                except Exception:
                    raw_meta = None
            if isinstance(raw_meta, dict):
                if "allowDuplicates" in raw_meta:
                    allow_duplicates = raw_meta.get("allowDuplicates") is not False
                elif "allow_duplicates" in raw_meta:
                    allow_duplicates = raw_meta.get("allow_duplicates") is not False
                if raw_meta.get("primaryKeyFieldId"):
                    pk_field_id = str(raw_meta.get("primaryKeyFieldId"))
                if raw_meta.get("displayNameFieldId"):
                    name_field_id = str(raw_meta.get("displayNameFieldId"))
            continue

        qm = _parse_qmeta_flags(q.get("options"))
        qid = str(q.get("id") or "")
        qlabel = str(q.get("label") or "")
        if qm.get("isPrimaryKey") and qid:
            pk_field_id = qid
            pk_label = qlabel or "Field"
        elif pk_field_id and qid == pk_field_id:
            pk_label = qlabel or "Field"

        if qm.get("isDisplayName") and qid:
            name_field_id = qid
        elif not auto_name_field_id and qid:
            low = qlabel.strip().lower()
            if "customer name" in low or low == "name" or low.endswith(" name"):
                auto_name_field_id = qid

    if allow_duplicates or not pk_field_id:
        return None

    submitted_raw = answers.get(pk_field_id)
    submitted_display = str(submitted_raw or "").strip()
    norm_submitted = _normalize_pk_value(submitted_raw)
    if not norm_submitted:
        return None

    s_res = _HTTP_SESSION.get(
        f"{supabase_url}/rest/v1/form_submissions",
        params={"form_id": f"eq.{form_id}", "select": "id,answers"},
        headers=db_headers,
        timeout=10,
    )
    existing_rows = s_res.json() if s_res.ok and s_res.content else []
    eff_name_id = name_field_id or auto_name_field_id

    for sub in existing_rows:
        sub_ans = sub.get("answers") if isinstance(sub.get("answers"), dict) else {}
        if _normalize_pk_value(sub_ans.get(pk_field_id)) == norm_submitted:
            existing_name = str(sub_ans.get(eff_name_id) or "").strip() if eff_name_id else ""
            if existing_name:
                msg = f"Customer '{existing_name}' already exists with this {pk_label} ({submitted_display})."
            else:
                msg = f"Duplicate entry: '{submitted_display}' already exists for {pk_label}."
            return jsonify({"error": msg, "primary_key_field_id": pk_field_id}), 409

    return None


@app.post("/api/forms/<form_id>/responses")
def submit_form_response(form_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    answers = body.get("answers")
    ans_err = _validate_answers_payload(answers)
    if ans_err:
        return jsonify({"error": ans_err}), 400

    task_id = str(body.get("task_id") or "").strip() or None
    if task_id is not None and not _is_valid_uuid(task_id):
        return jsonify({"error": "Invalid task ID."}), 400

    if task_id and ctx["role"] == "store_manager":
        chk_res = requests.get(
            f"{ctx['url']}/rest/v1/tasks",
            params={"id": f"eq.{task_id}", "assignee_id": f"eq.{ctx['caller_id']}", "select": "id", "limit": "1"},
            headers=ctx["headers"],
            timeout=10,
        )
        if not (chk_res.ok and chk_res.content and chk_res.json()):
            return jsonify({"error": "You can only submit tasks assigned to your store."}), 403

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    dup_err = _check_duplicate_submission(ctx["url"], db_headers, form_id, answers)
    if dup_err:
        return dup_err

    ins_res = requests.post(
        f"{ctx['url']}/rest/v1/form_submissions",
        headers={**ctx["headers"], "Prefer": "return=representation"},
        json={
            "form_id": form_id,
            "task_id": task_id,
            "submitted_by": ctx["caller_id"],
            "answers": answers,
        },
        timeout=10,
    )
    if not ins_res.ok:
        return jsonify({"error": "Could not save form submission."}), 500

    sub_rows = ins_res.json() if ins_res.content else []
    submission = sub_rows[0] if sub_rows else {}
    completed_at = submission.get("submitted_at") or datetime.utcnow().isoformat() + "Z"

    # Atomically mark matching task Completed in the same request
    target_task_id = task_id
    if not target_task_id:
        find_res = requests.get(
            f"{ctx['url']}/rest/v1/tasks",
            params={
                "form_id": f"eq.{form_id}",
                "assignee_id": f"eq.{ctx['caller_id']}",
                "status": "eq.Pending",
                "select": "id",
                "limit": "1",
            },
            headers=ctx["headers"],
            timeout=10,
        )
        found = find_res.json() if find_res.ok and find_res.content else []
        if found:
            target_task_id = found[0].get("id")

    task_updated = False
    if target_task_id:
        upd_res = requests.patch(
            f"{ctx['url']}/rest/v1/tasks",
            params={"id": f"eq.{target_task_id}"},
            headers={**ctx["headers"], "Prefer": "return=representation"},
            json={"status": "Completed", "completed_at": completed_at},
            timeout=10,
        )
        task_updated = upd_res.ok

    rem_res = requests.get(
        f"{ctx['url']}/rest/v1/tasks",
        params={
            "assignee_id": f"eq.{ctx['caller_id']}",
            "status": "eq.Pending",
            "select": "id,form_id,assignee_id,due_date,status,completed_at,created_at",
        },
        headers=ctx["headers"],
        timeout=10,
    )
    remaining = rem_res.json() if rem_res.ok and rem_res.content else []
    return jsonify({
        "submission": submission,
        "completed_task_id": target_task_id,
        "task_updated": task_updated,
        "pending_tasks": remaining,
    }), 200


@app.get("/api/forms/<form_id>/responses")
def form_responses(form_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    form_row, questions, rows, summary = _build_filtered_responses(ctx, form_id)
    if not form_row:
        return jsonify({"error": "Form not found."}), 404

    return jsonify({
        "form": form_row,
        "questions": questions,
        "total": len(rows),
        "responses": rows,
        "summary": summary,
    }), 200


@app.get("/api/forms/<form_id>/export.xlsx")
def export_form_excel(form_id: str) -> Any:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    form_row, questions, rows, _ = _build_filtered_responses(ctx, form_id)
    if not form_row:
        return jsonify({"error": "Form not found."}), 404

    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill
    except ImportError:
        return jsonify({"error": "openpyxl is not installed on server."}), 500

    wb = Workbook()
    ws = wb.active
    ws.title = "Responses"

    headers = ["Submission ID", "Store Name", "Submitted At", "Task Status"] + [
        str(q.get("label") or f"Question {i + 1}") for i, q in enumerate(questions)
    ]
    ws.append(headers)

    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")
    for cell in ws[1]:
        cell.fill = header_fill
        cell.font = header_font

    for row in rows:
        answers = row["answers"]
        vals: List[Any] = [
            row["submission_id"] or "",
            row["store_name"] or "",
            row["submitted_at"] or "",
            row["task_status"] or "",
        ]
        for q in questions:
            raw_ans = answers.get(q.get("id"))
            if isinstance(raw_ans, list):
                vals.append(", ".join(str(x) for x in raw_ans))
            elif raw_ans is None:
                vals.append("")
            elif isinstance(raw_ans, str) and raw_ans.startswith("data:image/"):
                vals.append("[Photo Attached]")
            else:
                vals.append(str(raw_ans))
        ws.append(vals)

    for col in ws.columns:
        max_len = max((len(str(c.value or "")) for c in col), default=12)
        ws.column_dimensions[col[0].column_letter].width = min(max(max_len + 4, 14), 48)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    slug = re.sub(r"[^a-zA-Z0-9]+", "_", form_row.get("title") or "Form").strip("_") or "Form"
    today = datetime.now().strftime("%Y-%m-%d")
    download_name = f"{slug}_{today}.xlsx"

    return send_file(
        buf,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=download_name,
    )


@app.delete("/api/admin/forms/<form_id>/hard-delete")
def hard_delete_form(form_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(form_id):
        return jsonify({"error": "Invalid form ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    url = ctx["url"]
    headers = ctx["headers"]

    sub_del = requests.delete(
        f"{url}/rest/v1/form_submissions",
        params={"form_id": f"eq.{form_id}"},
        headers=headers,
        timeout=10,
    )
    if not sub_del.ok:
        return jsonify({"error": "Could not delete form submissions."}), 500

    task_del = requests.delete(
        f"{url}/rest/v1/tasks",
        params={"form_id": f"eq.{form_id}"},
        headers=headers,
        timeout=10,
    )
    if not task_del.ok:
        return jsonify({"error": "Could not delete form tasks."}), 500

    q_del = requests.delete(
        f"{url}/rest/v1/form_questions",
        params={"form_id": f"eq.{form_id}"},
        headers=headers,
        timeout=10,
    )
    if not q_del.ok:
        return jsonify({"error": "Could not delete form questions."}), 500

    form_del = requests.delete(
        f"{url}/rest/v1/forms",
        params={"id": f"eq.{form_id}"},
        headers=headers,
        timeout=10,
    )
    if not form_del.ok:
        return jsonify({"error": "Could not delete form."}), 500

    return jsonify({
        "deleted": True,
        "message": "Form and all associated database records permanently deleted.",
    }), 200


@app.delete("/api/admin/tasks/<task_id>/hard-delete")
def hard_delete_task(task_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(task_id):
        return jsonify({"error": "Invalid task ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    url = ctx["url"]
    headers = ctx["headers"]

    sub_del = requests.delete(
        f"{url}/rest/v1/form_submissions",
        params={"task_id": f"eq.{task_id}"},
        headers=headers,
        timeout=10,
    )
    if not sub_del.ok:
        return jsonify({"error": "Could not delete task submissions."}), 500

    task_del = requests.delete(
        f"{url}/rest/v1/tasks",
        params={"id": f"eq.{task_id}"},
        headers=headers,
        timeout=10,
    )
    if not task_del.ok:
        return jsonify({"error": "Could not delete task."}), 500

    return jsonify({
        "deleted": True,
        "message": "Task and all associated database records permanently deleted.",
    }), 200


IST = timezone(timedelta(hours=5, minutes=30))


def _parse_hhmm(val: Any, default_sec: int = 0) -> Optional[dt_time]:
    s = str(val or "").strip()
    m = re.match(r"^(\d{1,2}):(\d{2})(?::(\d{2}))?$", s)
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    ss = int(m.group(3)) if m.group(3) is not None else default_sec
    if hh < 0 or hh > 23 or mm < 0 or mm > 59 or ss < 0 or ss > 59:
        return None
    return dt_time(hh, mm, ss)


def _format_12h(t_obj: dt_time) -> str:
    return datetime.combine(datetime.today().date(), t_obj).strftime("%I:%M %p")


def _load_dynamic_slots(supabase_url: str, db_headers: Dict[str, str], active_only: bool = True) -> List[Dict[str, Any]]:
    cache_k = f"slots:{'active' if active_only else 'all'}"
    cached = _cache_get(cache_k)
    if cached is not None:
        return cached

    params: Dict[str, str] = {"select": "id,label,start_time,end_time,is_active,sort_order", "order": "sort_order.asc,start_time.asc"}
    if active_only:
        params["is_active"] = "eq.true"
    try:
        res = _HTTP_SESSION.get(f"{supabase_url}/rest/v1/scorecard_slots", params=params, headers=db_headers, timeout=10)
        rows = res.json() if res.ok and res.content else []
    except Exception:
        rows = []

    slots: List[Dict[str, Any]] = []
    for r in rows:
        st_t = _parse_hhmm(r.get("start_time"), 0)
        en_t = _parse_hhmm(r.get("end_time"), 59)
        if not st_t or not en_t:
            continue
        start_disp = _format_12h(st_t)
        end_disp = _format_12h(en_t)
        slots.append({
            "id": str(r.get("id")),
            "label": str(r.get("label") or f"{start_disp} – {end_disp}"),
            "start": st_t,
            "end": en_t,
            "start_time": st_t.strftime("%H:%M"),
            "end_time": en_t.strftime("%H:%M"),
            "start_display": start_disp,
            "end_display": end_disp,
            "is_active": bool(r.get("is_active", True)),
            "sort_order": int(r.get("sort_order") or 0),
        })
    return _cache_set(cache_k, slots, 30.0)


def _get_active_ist_slot(now_ist: datetime, slots: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    t = now_ist.time().replace(tzinfo=None)
    for slot in slots:
        if slot["start"] <= t <= slot["end"]:
            return slot
    return None


@app.get("/api/scorecard/current-slot")
def scorecard_current_slot() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err
    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    now_ist = datetime.now(IST)
    slots = _load_dynamic_slots(ctx["url"], db_headers, active_only=True)
    active = _get_active_ist_slot(now_ist, slots)
    return jsonify({
        "slot_id": active["id"] if active else None,
        "slot_label": active["label"] if active else "",
    }), 200


@app.get("/api/admin/slots")
def admin_list_slots() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err
    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    slots = _load_dynamic_slots(ctx["url"], db_headers, active_only=False)
    out = [
        {
            "id": s["id"],
            "label": s["label"],
            "start_time": s["start_time"],
            "end_time": s["end_time"],
            "start_display": s["start_display"],
            "end_display": s["end_display"],
            "is_active": s["is_active"],
            "sort_order": s["sort_order"],
        }
        for s in slots
    ]
    return jsonify({"slots": out}), 200


@app.post("/api/admin/slots")
def admin_create_slot() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err
    body = request.get_json(silent=True) or {}
    label = str(body.get("label") or "").strip()
    st_t = _parse_hhmm(body.get("start_time"), 0)
    en_t = _parse_hhmm(body.get("end_time"), 59)
    is_active = bool(body.get("is_active", True))
    if len(label) < 2 or len(label) > 80:
        return jsonify({"error": "Slot label must be 2–80 characters."}), 400
    if not st_t or not en_t:
        return jsonify({"error": "Valid start_time and end_time (HH:MM) are required."}), 400
    if st_t >= en_t:
        return jsonify({"error": "End time must be after start time."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    ins_res = requests.post(
        f"{ctx['url']}/rest/v1/scorecard_slots",
        headers={**db_headers, "Prefer": "return=representation"},
        json={
            "label": label,
            "start_time": st_t.strftime("%H:%M:%S"),
            "end_time": en_t.strftime("%H:%M:%S"),
            "is_active": is_active,
            "sort_order": int(body.get("sort_order") or 0),
        },
        timeout=10,
    )
    if not ins_res.ok:
        return jsonify({"error": "Could not create slot. Ensure scorecard_slots table exists."}), 500
    _cache_invalidate("slots:")
    rows = ins_res.json() if ins_res.content else []
    return jsonify({"slot": rows[0] if rows else {}}), 201


@app.put("/api/admin/slots/<slot_id>")
def admin_update_slot(slot_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(slot_id):
        return jsonify({"error": "Invalid slot ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err
    body = request.get_json(silent=True) or {}
    patch: Dict[str, Any] = {}
    if "label" in body:
        lbl = str(body.get("label") or "").strip()
        if len(lbl) < 2 or len(lbl) > 80:
            return jsonify({"error": "Slot label must be 2–80 characters."}), 400
        patch["label"] = lbl
    if "start_time" in body:
        st_t = _parse_hhmm(body.get("start_time"), 0)
        if not st_t:
            return jsonify({"error": "Invalid start_time."}), 400
        patch["start_time"] = st_t.strftime("%H:%M:%S")
    if "end_time" in body:
        en_t = _parse_hhmm(body.get("end_time"), 59)
        if not en_t:
            return jsonify({"error": "Invalid end_time."}), 400
        patch["end_time"] = en_t.strftime("%H:%M:%S")
    if "is_active" in body:
        patch["is_active"] = bool(body.get("is_active"))
    if "sort_order" in body:
        patch["sort_order"] = int(body.get("sort_order") or 0)
    if not patch:
        return jsonify({"error": "No fields provided to update."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    upd_res = requests.patch(
        f"{ctx['url']}/rest/v1/scorecard_slots",
        params={"id": f"eq.{slot_id}"},
        headers={**db_headers, "Prefer": "return=representation"},
        json=patch,
        timeout=10,
    )
    rows = upd_res.json() if upd_res.ok and upd_res.content else []
    if not upd_res.ok or not rows:
        return jsonify({"error": "Could not update slot."}), 500
    _cache_invalidate("slots:")
    return jsonify({"slot": rows[0]}), 200


@app.delete("/api/admin/slots/<slot_id>")
def admin_delete_slot(slot_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(slot_id):
        return jsonify({"error": "Invalid slot ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err
    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key else ctx["headers"]
    )
    del_res = requests.delete(
        f"{ctx['url']}/rest/v1/scorecard_slots",
        params={"id": f"eq.{slot_id}"},
        headers=db_headers,
        timeout=10,
    )
    if not del_res.ok:
        return jsonify({"error": "Could not delete slot."}), 500
    _cache_invalidate("slots:")
    return jsonify({"deleted": True}), 200


@app.post("/api/scorecard/ping")
def scorecard_ping() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    requested_store_id = str(body.get("store_id") or "").strip()
    if ctx["role"] in ("admin", "asm") and requested_store_id:
        if not _is_valid_uuid(requested_store_id):
            return jsonify({"error": "Invalid store ID."}), 400
        store_id = requested_store_id
    else:
        store_id = ctx["caller_id"]
    store_name = str(body.get("store_name") or "").strip() or "Store"

    _, service_key = _get_supabase_config()
    db_headers = (
        {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        if service_key
        else ctx["headers"]
    )

    now_ist = datetime.now(IST)
    today_ist = now_ist.date().isoformat()
    slots = _load_dynamic_slots(ctx["url"], db_headers, active_only=True)
    active_slot = _get_active_ist_slot(now_ist, slots)

    if not active_slot:
        return jsonify({
            "logged": False,
            "slot_id": None,
            "log_date": today_ist,
            "message": "Exported outside official slot windows.",
        }), 200

    upsert_res = requests.post(
        f"{ctx['url']}/rest/v1/scorecard_pings",
        params={"on_conflict": "store_id,log_date,slot_id"},
        headers={**db_headers, "Prefer": "resolution=merge-duplicates,return=representation"},
        json={
            "store_id": store_id,
            "store_name": store_name[:120],
            "log_date": today_ist,
            "slot_id": active_slot["id"],
            "exported_at": now_ist.isoformat(),
        },
        timeout=10,
    )
    if not upsert_res.ok:
        return jsonify({"logged": False, "error": "Could not log scorecard ping."}), 500

    # 30-day rolling auto-cleanup
    cutoff_date = (now_ist.date() - timedelta(days=30)).isoformat()
    try:
        requests.delete(
            f"{ctx['url']}/rest/v1/scorecard_pings",
            params={"log_date": f"lt.{cutoff_date}"},
            headers=db_headers,
            timeout=5,
        )
    except Exception:
        pass

    return jsonify({
        "logged": True,
        "slot_id": active_slot["id"],
        "log_date": today_ist,
        "exported_at_ist": now_ist.strftime("%I:%M %p"),
    }), 200


@app.get("/api/scorecard/tracker")
def scorecard_tracker() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    now_ist = datetime.now(IST)
    today_ist = now_ist.date().isoformat()
    selected_date = str(request.args.get("date") or today_ist).strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", selected_date):
        selected_date = today_ist
    else:
        try:
            datetime.strptime(selected_date, "%Y-%m-%d")
        except ValueError:
            selected_date = today_ist

    _, service_key = _get_supabase_config()
    db_headers = (
        {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        if service_key
        else ctx["headers"]
    )

    def _fetch_stores() -> List[Dict[str, Any]]:
        r = _HTTP_SESSION.get(
            f"{ctx['url']}/rest/v1/profiles",
            params={"role": "in.(store_manager,member)", "select": "id,name,email,whatsapp_number", "order": "name.asc"},
            headers=db_headers,
            timeout=10,
        )
        if not r.ok:
            r = _HTTP_SESSION.get(
                f"{ctx['url']}/rest/v1/profiles",
                params={"role": "in.(store_manager,member)", "select": "id,name,email", "order": "name.asc"},
                headers=db_headers,
                timeout=10,
            )
        return r.json() if r.ok and r.content else []

    def _fetch_pings() -> List[Dict[str, Any]]:
        r = _HTTP_SESSION.get(
            f"{ctx['url']}/rest/v1/scorecard_pings",
            params={"log_date": f"eq.{selected_date}", "select": "store_id,slot_id,exported_at"},
            headers=db_headers,
            timeout=10,
        )
        return r.json() if r.ok and r.content else []

    def _fetch_subs() -> Dict[str, int]:
        counts: Dict[str, int] = {}
        try:
            sr = _HTTP_SESSION.get(
                f"{ctx['url']}/rest/v1/push_subscriptions",
                params={"select": "store_id"},
                headers=db_headers,
                timeout=10,
            )
            if sr.ok and sr.content:
                for row in sr.json():
                    ssid = row.get("store_id") or ""
                    if ssid:
                        counts[ssid] = counts.get(ssid, 0) + 1
        except Exception:
            pass
        return counts

    stores_fut = _EXECUTOR.submit(_fetch_stores)
    pings_fut = _EXECUTOR.submit(_fetch_pings)
    subs_fut = _EXECUTOR.submit(_fetch_subs)
    slots_fut = _EXECUTOR.submit(_load_dynamic_slots, ctx["url"], db_headers, True)

    stores = stores_fut.result()
    pings = pings_fut.result()
    push_counts = subs_fut.result()
    slots = slots_fut.result()

    ping_map: Dict[Tuple[str, str], str] = {}
    for p in pings:
        sid = p.get("store_id") or ""
        sl = p.get("slot_id") or ""
        exp = str(p.get("exported_at") or "")
        if sid and sl:
            try:
                dt_obj = datetime.fromisoformat(exp.replace("Z", "+00:00")).astimezone(IST)
                ping_map[(sid, sl)] = dt_obj.strftime("%I:%M %p")
            except Exception:
                ping_map[(sid, sl)] = "Done"

    now_time = now_ist.time().replace(tzinfo=None)
    active_slot = _get_active_ist_slot(now_ist, slots) if selected_date == today_ist else None
    if not slots:
        target_slot = None
    elif selected_date == today_ist:
        if active_slot:
            target_slot = active_slot
        else:
            started_slots = [s for s in slots if s["start"] <= now_time]
            target_slot = started_slots[-1] if started_slots else slots[0]
    else:
        target_slot = slots[-1]

    store_rows = []
    for st in stores:
        sid = st.get("id") or ""
        slot_states = {}
        missing_labels = []
        for sl in slots:
            sl_id = sl["id"]
            if (sid, sl_id) in ping_map:
                slot_states[sl_id] = {"status": "completed", "time": ping_map[(sid, sl_id)]}
            elif selected_date < today_ist:
                slot_states[sl_id] = {"status": "missed", "time": None}
                missing_labels.append(sl["label"])
            elif selected_date > today_ist:
                slot_states[sl_id] = {"status": "upcoming", "time": None}
            else:
                if sl["start"] <= now_time <= sl["end"]:
                    slot_states[sl_id] = {"status": "due", "time": None}
                    missing_labels.append(sl["label"])
                elif now_time > sl["end"]:
                    slot_states[sl_id] = {"status": "missed", "time": None}
                    missing_labels.append(sl["label"])
                else:
                    slot_states[sl_id] = {"status": "upcoming", "time": None}

        dev_cnt = push_counts.get(sid, 0)
        target_status = (slot_states.get(target_slot["id"]) or {}).get("status", "upcoming") if target_slot else "upcoming"
        store_rows.append({
            "store_id": sid,
            "store_name": st.get("name") or "Store",
            "whatsapp_number": _normalize_whatsapp_number(st.get("whatsapp_number")),
            "push_enabled": dev_cnt > 0,
            "push_devices": dev_cnt,
            "target_slot_status": target_status,
            "slots": slot_states,
            "missing_slots": missing_labels,
        })

    return jsonify({
        "date": selected_date,
        "today_ist": today_ist,
        "current_slot": active_slot["id"] if active_slot else None,
        "target_slot": {"id": target_slot["id"], "label": target_slot["label"], "start_display": target_slot["start_display"], "end_display": target_slot["end_display"]} if target_slot else None,
        "push_enabled_count": sum(1 for r in store_rows if r["push_enabled"]),
        "slots": [{"id": s["id"], "label": s["label"], "start_display": s["start_display"], "end_display": s["end_display"]} for s in slots],
        "stores": store_rows,
    }), 200


@app.patch("/api/scorecard/store-whatsapp")
def update_store_whatsapp() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    store_id = str(body.get("store_id") or "").strip()
    if not _is_valid_uuid(store_id):
        return jsonify({"error": "Valid store_id is required."}), 400
    phone = _normalize_whatsapp_number(body.get("whatsapp_number"))
    if not phone:
        return jsonify({"error": "Enter a valid 10-digit mobile number (or with 91 prefix)."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        if service_key
        else ctx["headers"]
    )
    res = requests.patch(
        f"{ctx['url']}/rest/v1/profiles",
        params={"id": f"eq.{store_id}"},
        headers={**db_headers, "Prefer": "return=representation"},
        json={"whatsapp_number": phone},
        timeout=10,
    )
    if not res.ok:
        if "whatsapp_number" in (res.text or ""):
            return jsonify({"error": "Missing whatsapp_number column in profiles table. Run the SQL migration first."}), 400
        return jsonify({"error": "Could not update WhatsApp number."}), 500
    return jsonify({"store_id": store_id, "whatsapp_number": phone}), 200


def _get_vapid_config() -> Tuple[str, str, str]:
    file_env = _load_env_file(ROOT_ENV_LOCAL)
    pub_key = (
        os.environ.get("VAPID_PUBLIC_KEY")
        or file_env.get("VAPID_PUBLIC_KEY")
        or ""
    ).strip()
    priv_key = (
        os.environ.get("VAPID_PRIVATE_KEY")
        or file_env.get("VAPID_PRIVATE_KEY")
        or ""
    ).strip()
    claims_email = (
        os.environ.get("VAPID_CLAIMS_EMAIL")
        or file_env.get("VAPID_CLAIMS_EMAIL")
        or "mailto:support@hreeem.com"
    ).strip()
    if claims_email and not claims_email.startswith("mailto:"):
        claims_email = f"mailto:{claims_email}"
    return pub_key, priv_key, claims_email


@app.get("/api/push/vapid-public-key")
def get_vapid_public_key() -> Tuple[Response, int]:
    pub_key, _, _ = _get_vapid_config()
    if not pub_key:
        return jsonify({"error": "Push notifications are not configured on this server."}), 503
    return jsonify({"publicKey": pub_key}), 200


@app.post("/api/push/subscribe")
def push_subscribe() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    sub = body.get("subscription") if isinstance(body.get("subscription"), dict) else None
    if not sub:
        return jsonify({"error": "Valid push subscription object is required."}), 400

    endpoint = str(sub.get("endpoint") or "").strip()
    keys = sub.get("keys") if isinstance(sub.get("keys"), dict) else {}
    p256dh = str(keys.get("p256dh") or "").strip()
    auth_key = str(keys.get("auth") or "").strip()
    if not endpoint.startswith("https://") or len(endpoint) > 1000 or not p256dh or not auth_key:
        return jsonify({"error": "Invalid push subscription endpoint or keys."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        if service_key
        else ctx["headers"]
    )

    upsert_res = requests.post(
        f"{ctx['url']}/rest/v1/push_subscriptions",
        params={"on_conflict": "endpoint"},
        headers={**db_headers, "Prefer": "resolution=merge-duplicates,return=representation"},
        json={
            "store_id": ctx["caller_id"],
            "endpoint": endpoint,
            "subscription_json": {
                "endpoint": endpoint,
                "keys": {"p256dh": p256dh, "auth": auth_key},
            },
            "updated_at": datetime.utcnow().isoformat() + "Z",
        },
        timeout=10,
    )
    if not upsert_res.ok:
        return jsonify({"error": "Could not save push subscription."}), 500
    return jsonify({"subscribed": True}), 200


def _send_slot_push_notifications(
    supabase_url: str,
    db_headers: Dict[str, str],
    target_slot: Dict[str, Any],
    is_slot_start: bool = False,
) -> Tuple[Response, int]:
    pub_key, priv_key, claims_email = _get_vapid_config()
    if not pub_key or not priv_key:
        return jsonify({"error": "VAPID keys are not configured on this server."}), 503

    try:
        from pywebpush import webpush, WebPushException
    except ImportError:
        return jsonify({"error": "pywebpush is not installed on this server."}), 500

    today_ist = datetime.now(IST).date().isoformat()
    p_res = requests.get(
        f"{supabase_url}/rest/v1/profiles",
        params={"role": "in.(store_manager,member)", "select": "id,name"},
        headers=db_headers,
        timeout=10,
    )
    stores = p_res.json() if p_res.ok and p_res.content else []

    ping_res = requests.get(
        f"{supabase_url}/rest/v1/scorecard_pings",
        params={"log_date": f"eq.{today_ist}", "slot_id": f"eq.{target_slot['id']}", "select": "store_id"},
        headers=db_headers,
        timeout=10,
    )
    completed_ids = {r.get("store_id") for r in (ping_res.json() if ping_res.ok and ping_res.content else []) if r.get("store_id")}
    pending_stores = {st["id"]: (st.get("name") or "Store") for st in stores if st.get("id") and st["id"] not in completed_ids}

    if not pending_stores:
        return jsonify({
            "slot_id": target_slot["id"],
            "slot_label": target_slot["label"],
            "pending_stores": 0,
            "sent": 0,
            "message": "All stores have already exported for this slot!",
        }), 200

    sub_res = requests.get(
        f"{supabase_url}/rest/v1/push_subscriptions",
        params={"select": "id,store_id,endpoint,subscription_json"},
        headers=db_headers,
        timeout=10,
    )
    all_subs = sub_res.json() if sub_res.ok and sub_res.content else []
    target_subs = [s for s in all_subs if s.get("store_id") in pending_stores and isinstance(s.get("subscription_json"), dict)]

    sent = 0
    failed = 0
    title_prefix = "Slot Started" if is_slot_start else "Scorecard Reminder"
    for sub_row in target_subs:
        store_name = pending_stores.get(sub_row.get("store_id"), "Store")
        body_msg = (
            f"{store_name}: Window is now open! Please export & share your scorecard PNG."
            if is_slot_start
            else f"{store_name}: Please export & share your scorecard PNG now."
        )
        payload = json.dumps({
            "title": f"{title_prefix} • {target_slot['label']}",
            "body": body_msg,
            "url": "/reports/create",
        })
        try:
            webpush(
                subscription_info=sub_row["subscription_json"],
                data=payload,
                vapid_private_key=priv_key,
                vapid_claims={"sub": claims_email},
                ttl=3600,
            )
            sent += 1
        except WebPushException as exc:
            failed += 1
            status_code = getattr(getattr(exc, "response", None), "status_code", None)
            if status_code in (404, 410) and sub_row.get("id"):
                try:
                    requests.delete(
                        f"{supabase_url}/rest/v1/push_subscriptions",
                        params={"id": f"eq.{sub_row['id']}"},
                        headers=db_headers,
                        timeout=5,
                    )
                except Exception:
                    pass
        except Exception:
            failed += 1

    # Also re-dispatch any active Repeatable Admin Alerts on slot start
    if is_slot_start:
        try:
            rep_res = requests.get(
                f"{supabase_url}/rest/v1/notifications",
                params={"is_active": "eq.true", "is_repeatable": "eq.true", "send_push": "eq.true", "select": "id,title,message,style,target_role,target_user_id"},
                headers=db_headers,
                timeout=8,
            )
            rep_list = rep_res.json() if rep_res.ok and rep_res.content else []
            for rn in rep_list:
                uids = _resolve_target_user_ids(supabase_url, db_headers, rn.get("target_role") or "all", rn.get("target_user_id"))
                rid = rn.get("id")
                rurl = f"/?open_notif={rid}" if rid else "/reports/create"
                _dispatch_push_for_users(supabase_url, db_headers, uids, rn.get("title") or "Alert", rn.get("message") or "", rurl, rid)
        except Exception:
            pass

    return jsonify({
        "slot_id": target_slot["id"],
        "slot_label": target_slot["label"],
        "pending_stores": len(pending_stores),
        "subscribed_devices": len(target_subs),
        "sent": sent,
        "failed": failed,
    }), 200


@app.post("/api/push/notify-pending-slot")
def push_notify_pending_slot() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm"))
    if err:
        return err

    _, service_key = _get_supabase_config()
    db_headers = (
        {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        }
        if service_key
        else ctx["headers"]
    )

    now_ist = datetime.now(IST)
    now_time = now_ist.time().replace(tzinfo=None)
    slots = _load_dynamic_slots(ctx["url"], db_headers, active_only=True)
    if not slots:
        return jsonify({"slot_id": None, "pending_stores": 0, "sent": 0, "message": "No active scorecard slots configured."}), 200
    target_slot = _get_active_ist_slot(now_ist, slots)
    if not target_slot:
        started_slots = [s for s in slots if s["start"] <= now_time]
        if started_slots:
            target_slot = started_slots[-1]
    if not target_slot:
        return jsonify({
            "slot_id": None,
            "pending_stores": 0,
            "sent": 0,
            "message": f"{slots[0]['label']} has not started yet today (starts at {slots[0]['start_display']} IST).",
        }), 200

    return _send_slot_push_notifications(ctx["url"], db_headers, target_slot, is_slot_start=False)


@app.route("/api/cron/slot-start", methods=["GET", "POST"])
def cron_slot_start() -> Tuple[Response, int]:
    file_env = _load_env_file(ROOT_ENV_LOCAL)
    cron_secret = (os.environ.get("CRON_SECRET") or file_env.get("CRON_SECRET") or "").strip()
    auth_header = request.headers.get("Authorization", "")
    token = re.sub(r"^Bearer\s+", "", auth_header, flags=re.IGNORECASE).strip()
    if not cron_secret or token != cron_secret:
        return jsonify({"error": "Unauthorized"}), 401

    supabase_url, service_key = _get_supabase_config()
    if not supabase_url or not service_key:
        return jsonify({"error": "Server configuration missing."}), 500

    db_headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    now_ist = datetime.now(IST)
    slots = _load_dynamic_slots(supabase_url, db_headers, active_only=True)
    target_slot = _get_active_ist_slot(now_ist, slots)
    if not target_slot:
        return jsonify({"slot_id": None, "sent": 0, "message": "Not inside an active scorecard slot window."}), 200

    force = str(request.args.get("force") or "").lower() == "true"
    if not force:
        now_dt = now_ist.replace(tzinfo=None)
        slot_start_dt = datetime.combine(now_dt.date(), target_slot["start"])
        elapsed_min = (now_dt - slot_start_dt).total_seconds() / 60.0
        if elapsed_min < 0 or elapsed_min > 25:
            return jsonify({"slot_id": target_slot["id"], "sent": 0, "message": "Outside 25-min slot start window."}), 200

    return _send_slot_push_notifications(supabase_url, db_headers, target_slot, is_slot_start=True)


VALID_NOTIF_STYLES = {"info", "warning", "urgent", "task"}
VALID_NOTIF_TARGETS = {"all", "asm", "store_manager", "specific_user"}


def _cleanup_old_notifications(supabase_url: str, db_headers: Dict[str, str]) -> None:
    cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    try:
        requests.delete(
            f"{supabase_url}/rest/v1/notifications",
            params={"created_at": f"lt.{cutoff_iso}"},
            headers=db_headers,
            timeout=5,
        )
    except Exception:
        pass


def _dispatch_push_for_users(
    supabase_url: str,
    db_headers: Dict[str, str],
    target_user_ids: List[str],
    title: str,
    body: str,
    url: str = "/tasks",
    notification_id: Optional[str] = None,
) -> int:
    pub_key, priv_key, claims_email = _get_vapid_config()
    if not pub_key or not priv_key or not target_user_ids:
        return 0
    try:
        from pywebpush import webpush, WebPushException
    except ImportError:
        return 0

    uid_set = set(u for u in target_user_ids if u)
    if not uid_set:
        return 0
    sub_res = requests.get(
        f"{supabase_url}/rest/v1/push_subscriptions",
        params={"select": "id,store_id,subscription_json"},
        headers=db_headers,
        timeout=10,
    )
    all_subs = sub_res.json() if sub_res.ok and sub_res.content else []
    payload = json.dumps({"title": title, "body": body, "url": url, "notification_id": notification_id})
    sent = 0
    for s in all_subs:
        if s.get("store_id") not in uid_set or not isinstance(s.get("subscription_json"), dict):
            continue
        try:
            webpush(
                subscription_info=s["subscription_json"],
                data=payload,
                vapid_private_key=priv_key,
                vapid_claims={"sub": claims_email},
                ttl=3600,
            )
            sent += 1
        except WebPushException as exc:
            status_code = getattr(getattr(exc, "response", None), "status_code", None)
            if status_code in (404, 410) and s.get("id"):
                try:
                    requests.delete(
                        f"{supabase_url}/rest/v1/push_subscriptions",
                        params={"id": f"eq.{s['id']}"},
                        headers=db_headers,
                        timeout=5,
                    )
                except Exception:
                    pass
        except Exception:
            pass
    return sent


def _resolve_target_user_ids(
    supabase_url: str,
    db_headers: Dict[str, str],
    target_role: str,
    target_user_id: Optional[str],
) -> List[str]:
    if target_role == "specific_user":
        return [target_user_id] if target_user_id else []
    params: Dict[str, str] = {"select": "id,role"}
    if target_role == "asm":
        params["role"] = "eq.asm"
    elif target_role == "store_manager":
        params["role"] = "in.(store_manager,member)"
    p_res = requests.get(f"{supabase_url}/rest/v1/profiles", params=params, headers=db_headers, timeout=10)
    rows = p_res.json() if p_res.ok and p_res.content else []
    return [r["id"] for r in rows if r.get("id")]


@app.get("/api/admin/notifications")
def admin_list_notifications() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )
    n_fut = _EXECUTOR.submit(
        _HTTP_SESSION.get,
        f"{ctx['url']}/rest/v1/notifications",
        params={"select": "*", "order": "created_at.desc"},
        headers=db_headers,
        timeout=10,
    )
    r_fut = _EXECUTOR.submit(
        _HTTP_SESSION.get,
        f"{ctx['url']}/rest/v1/notification_reads",
        params={"select": "notification_id"},
        headers=db_headers,
        timeout=10,
    )
    p_fut = _EXECUTOR.submit(
        _HTTP_SESSION.get,
        f"{ctx['url']}/rest/v1/profiles",
        params={"select": "id,name"},
        headers=db_headers,
        timeout=10,
    )

    n_res = n_fut.result()
    if not n_res.ok:
        return jsonify({"error": "Could not load notifications. Ensure notifications table exists."}), 500
    notifs = n_res.json() if n_res.content else []

    r_res = r_fut.result()
    reads = r_res.json() if r_res.ok and r_res.content else []
    read_counts: Dict[str, int] = {}
    for r in reads:
        nid = r.get("notification_id")
        if nid:
            read_counts[nid] = read_counts.get(nid, 0) + 1

    p_res = p_fut.result()
    profs = {p["id"]: p.get("name") for p in (p_res.json() if p_res.ok and p_res.content else []) if p.get("id")}

    for n in notifs:
        n["read_count"] = read_counts.get(n.get("id"), 0)
        n["target_user_name"] = profs.get(n.get("target_user_id")) if n.get("target_user_id") else None

    return jsonify({"notifications": notifs}), 200


@app.post("/api/admin/notifications")
def admin_create_notification() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    title = str(body.get("title") or "").strip()
    message = str(body.get("message") or "").strip()
    style = str(body.get("style") or "info").strip().lower()
    target_role = str(body.get("target_role") or "all").strip().lower()
    target_user_id = str(body.get("target_user_id") or "").strip() or None
    send_push = bool(body.get("send_push", True))
    is_repeatable = bool(body.get("is_repeatable", False))

    if len(title) < 2 or len(title) > 120:
        return jsonify({"error": "Title must be between 2 and 120 characters."}), 400
    if len(message) < 2 or len(message) > 1000:
        return jsonify({"error": "Message must be between 2 and 1000 characters."}), 400
    if style not in VALID_NOTIF_STYLES:
        return jsonify({"error": "Invalid notification style."}), 400
    if target_role not in VALID_NOTIF_TARGETS:
        return jsonify({"error": "Invalid target audience."}), 400
    if target_role == "specific_user":
        if not target_user_id or not _is_valid_uuid(target_user_id):
            return jsonify({"error": "Valid Store / User selection is required for specific user alerts."}), 400
    else:
        target_user_id = None

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )

    ins_payload = {
        "title": title,
        "message": message,
        "style": style,
        "target_role": target_role,
        "target_user_id": target_user_id,
        "is_active": True,
        "send_push": send_push,
        "is_repeatable": is_repeatable,
    }
    ins_res = requests.post(
        f"{ctx['url']}/rest/v1/notifications",
        headers={**db_headers, "Prefer": "return=representation"},
        json=ins_payload,
        timeout=10,
    )
    if not ins_res.ok and "is_repeatable" in (ins_res.text or ""):
        ins_payload.pop("is_repeatable", None)
        ins_res = requests.post(
            f"{ctx['url']}/rest/v1/notifications",
            headers={**db_headers, "Prefer": "return=representation"},
            json=ins_payload,
            timeout=10,
        )
    if not ins_res.ok:
        return jsonify({"error": "Could not publish notification."}), 500
    rows = ins_res.json() if ins_res.content else []
    created = rows[0] if rows else {}

    _cleanup_old_notifications(ctx["url"], db_headers)

    push_sent = 0
    if send_push:
        uids = _resolve_target_user_ids(ctx["url"], db_headers, target_role, target_user_id)
        cid = created.get("id")
        target_url = f"/tasks?open_notif={cid}" if style == "task" and cid else (f"/?open_notif={cid}" if cid else "/reports/create")
        push_sent = _dispatch_push_for_users(ctx["url"], db_headers, uids, title, message, target_url, cid)

    return jsonify({"notification": created, "push_sent": push_sent}), 201


@app.put("/api/admin/notifications/<notif_id>")
def admin_update_notification(notif_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(notif_id):
        return jsonify({"error": "Invalid notification ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    patch_data: Dict[str, Any] = {}
    if "is_active" in body:
        patch_data["is_active"] = bool(body.get("is_active"))
    if "title" in body:
        title = str(body.get("title") or "").strip()
        if len(title) < 2 or len(title) > 120:
            return jsonify({"error": "Title must be between 2 and 120 characters."}), 400
        patch_data["title"] = title
    if "message" in body:
        msg = str(body.get("message") or "").strip()
        if len(msg) < 2 or len(msg) > 1000:
            return jsonify({"error": "Message must be between 2 and 1000 characters."}), 400
        patch_data["message"] = msg
    if "style" in body:
        style = str(body.get("style") or "").strip().lower()
        if style not in VALID_NOTIF_STYLES:
            return jsonify({"error": "Invalid notification style."}), 400
        patch_data["style"] = style
    if "target_role" in body:
        target_role = str(body.get("target_role") or "").strip().lower()
        if target_role not in VALID_NOTIF_TARGETS:
            return jsonify({"error": "Invalid target audience."}), 400
        patch_data["target_role"] = target_role
        if target_role == "specific_user":
            tuid = str(body.get("target_user_id") or "").strip()
            if not _is_valid_uuid(tuid):
                return jsonify({"error": "Valid Store / User selection is required."}), 400
            patch_data["target_user_id"] = tuid
        else:
            patch_data["target_user_id"] = None
    if "send_push" in body:
        patch_data["send_push"] = bool(body.get("send_push"))
    if "is_repeatable" in body:
        patch_data["is_repeatable"] = bool(body.get("is_repeatable"))

    if not patch_data:
        return jsonify({"error": "No valid fields provided to update."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )
    upd_res = requests.patch(
        f"{ctx['url']}/rest/v1/notifications",
        params={"id": f"eq.{notif_id}"},
        headers={**db_headers, "Prefer": "return=representation"},
        json=patch_data,
        timeout=10,
    )
    rows = upd_res.json() if upd_res.ok and upd_res.content else []
    if not upd_res.ok or not rows:
        return jsonify({"error": "Could not update notification."}), 500
    return jsonify({"notification": rows[0]}), 200


@app.delete("/api/admin/notifications/<notif_id>")
def admin_delete_notification(notif_id: str) -> Tuple[Response, int]:
    if not _is_valid_uuid(notif_id):
        return jsonify({"error": "Invalid notification ID."}), 400
    ctx, err = _verify_forms_caller(("admin",))
    if err:
        return err

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )
    del_res = requests.delete(
        f"{ctx['url']}/rest/v1/notifications",
        params={"id": f"eq.{notif_id}"},
        headers=db_headers,
        timeout=10,
    )
    if not del_res.ok:
        return jsonify({"error": "Could not delete notification."}), 500
    return jsonify({"deleted": True}), 200


@app.get("/api/notifications/my")
def get_my_notifications() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )

    uid = ctx["caller_id"]
    role = ctx["role"]
    n_fut = _EXECUTOR.submit(
        _HTTP_SESSION.get,
        f"{ctx['url']}/rest/v1/notifications",
        params={"is_active": "eq.true", "select": "*", "order": "created_at.desc", "limit": "60"},
        headers=db_headers,
        timeout=10,
    )
    r_fut = _EXECUTOR.submit(
        _HTTP_SESSION.get,
        f"{ctx['url']}/rest/v1/notification_reads",
        params={"user_id": f"eq.{uid}", "select": "notification_id"},
        headers=db_headers,
        timeout=10,
    )

    n_res = n_fut.result()
    if not n_res.ok:
        return jsonify({"notifications": [], "unread_count": 0}), 200
    all_active = n_res.json() if n_res.content else []

    visible = [
        n for n in all_active
        if n.get("target_role") == "all"
        or n.get("target_role") == role
        or n.get("target_user_id") == uid
    ]

    r_res = r_fut.result()
    read_ids = {r.get("notification_id") for r in (r_res.json() if r_res.ok and r_res.content else []) if r.get("notification_id")}

    unread_count = 0
    for n in visible:
        is_read = n.get("id") in read_ids
        n["is_read"] = is_read
        if not is_read:
            unread_count += 1

    return jsonify({"notifications": visible, "unread_count": unread_count}), 200


@app.post("/api/notifications/mark-read")
def mark_notifications_read() -> Tuple[Response, int]:
    ctx, err = _verify_forms_caller(("admin", "asm", "store_manager"))
    if err:
        return err

    body = request.get_json(silent=True) or {}
    notif_id = str(body.get("notification_id") or "").strip()
    if not notif_id:
        return jsonify({"error": "notification_id is required."}), 400
    if notif_id != "all" and not _is_valid_uuid(notif_id):
        return jsonify({"error": "Invalid notification_id."}), 400

    _, service_key = _get_supabase_config()
    db_headers = (
        {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
        if service_key
        else ctx["headers"]
    )
    uid = ctx["caller_id"]

    if notif_id == "all":
        n_res = requests.get(
            f"{ctx['url']}/rest/v1/notifications",
            params={"is_active": "eq.true", "select": "id,target_role,target_user_id"},
            headers=db_headers,
            timeout=10,
        )
        all_active = n_res.json() if n_res.ok and n_res.content else []
        role = ctx["role"]
        target_ids = [
            n["id"] for n in all_active
            if n.get("id") and (n.get("target_role") == "all" or n.get("target_role") == role or n.get("target_user_id") == uid)
        ]
    else:
        target_ids = [notif_id]

    if target_ids:
        now_iso = datetime.now(timezone.utc).isoformat()
        rows = [{"notification_id": nid, "user_id": uid, "read_at": now_iso} for nid in target_ids]
        requests.post(
            f"{ctx['url']}/rest/v1/notification_reads",
            params={"on_conflict": "notification_id,user_id"},
            headers={**db_headers, "Prefer": "resolution=merge-duplicates"},
            json=rows,
            timeout=10,
        )

    return jsonify({"marked": len(target_ids)}), 200


@app.get("/api/public/task/<public_token>")
def get_public_task(public_token: str) -> Tuple[Response, int]:
    supabase_url, service_key = _get_supabase_config()
    if not supabase_url or not service_key:
        return jsonify({"error": "Server configuration missing."}), 500

    token_val = str(public_token or "").strip()
    if not PUBLIC_TOKEN_RE.match(token_val):
        return jsonify({"error": "Task link not found."}), 404

    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    t_res = requests.get(
        f"{supabase_url}/rest/v1/tasks",
        params={"public_token": f"eq.{token_val}", "select": "id,form_id,assignee_id,due_date,status,completed_at,public_token", "limit": "1"},
        headers=headers,
        timeout=10,
    )
    tasks = t_res.json() if t_res.ok and t_res.content else []
    if not tasks:
        return jsonify({"error": "Task link not found or expired."}), 404
    task = tasks[0]

    p_res = requests.get(
        f"{supabase_url}/rest/v1/profiles",
        params={"id": f"eq.{task.get('assignee_id')}", "select": "name", "limit": "1"},
        headers=headers,
        timeout=10,
    )
    profs = p_res.json() if p_res.ok and p_res.content else []
    store_name = profs[0].get("name") if profs else "Store"

    f_res = requests.get(
        f"{supabase_url}/rest/v1/forms",
        params={"id": f"eq.{task.get('form_id')}", "select": "id,title,subtitle", "limit": "1"},
        headers=headers,
        timeout=10,
    )
    forms = f_res.json() if f_res.ok and f_res.content else []
    if not forms:
        return jsonify({"error": "Linked form not found."}), 404
    form_row = forms[0]

    q_res = requests.get(
        f"{supabase_url}/rest/v1/form_questions",
        params={"form_id": f"eq.{form_row['id']}", "select": "id,position,label,type,options,required", "order": "position.asc"},
        headers=headers,
        timeout=10,
    )
    raw_questions = q_res.json() if q_res.ok and q_res.content else []

    settings = {"isActive": True, "allowMultiple": True, "isShareable": True, "deadline": ""}
    questions = []
    for q in raw_questions:
        if q.get("position") == -1 or q.get("label") == "__form_settings__":
            raw_meta = q.get("options")[0] if isinstance(q.get("options"), list) and q.get("options") else q.get("options")
            if isinstance(raw_meta, str) and raw_meta.startswith("__meta__:"):
                try:
                    raw_meta = json.loads(raw_meta[9:])
                except Exception:
                    raw_meta = None
            if isinstance(raw_meta, dict):
                settings = {
                    "isActive": raw_meta.get("isActive", True) is not False,
                    "allowMultiple": raw_meta.get("allowMultiple", True) is not False,
                    "isShareable": raw_meta.get("isShareable", True) is not False,
                    "allowDuplicates": raw_meta.get("allowDuplicates", True) is not False,
                    "priority": "P2" if raw_meta.get("priority") == "P2" else "P1",
                    "deadline": str(raw_meta.get("deadline") or ""),
                }
            continue

        raw_opts = q.get("options")
        choices: List[str] = []
        hint = ""
        condition = None
        q_type = q.get("type") or "Short Text"
        if isinstance(raw_opts, list):
            for item in raw_opts:
                if isinstance(item, str) and item.startswith("__qmeta__:"):
                    try:
                        qm = json.loads(item[10:])
                        if isinstance(qm, dict):
                            hint = str(qm.get("hint") or "")
                            if qm.get("fieldType"):
                                q_type = qm["fieldType"]
                            condition = qm.get("condition")
                    except Exception:
                        pass
                else:
                    choices.append(str(item))
        elif isinstance(raw_opts, dict):
            choices = list(raw_opts.get("choices") or [])
            hint = str(raw_opts.get("hint") or "")
            q_type = raw_opts.get("fieldType") or q_type
            condition = raw_opts.get("condition")

        questions.append({
            "id": q.get("id"),
            "label": q.get("label"),
            "type": q_type,
            "options": choices,
            "hint": hint,
            "condition": condition,
            "required": bool(q.get("required")),
        })

    if settings.get("isShareable") is False:
        return jsonify({"error": "This form is marked non-shareable. Please sign in to complete it."}), 403
    if settings.get("priority") == "P2" and task.get("status") != "Completed":
        return jsonify({"error": "First response for this P2 task must be submitted in the app before the share link can be used."}), 403

    return jsonify({
        "task_id": task.get("id"),
        "public_token": token_val,
        "store_name": store_name,
        "due_date": task.get("due_date") or "",
        "status": task.get("status") or "Pending",
        "form": {
            "id": form_row.get("id"),
            "title": form_row.get("title"),
            "subtitle": form_row.get("subtitle") or "",
            "settings": settings,
            "questions": questions,
        },
    }), 200


@app.post("/api/public/task/<public_token>/submit")
def submit_public_task(public_token: str) -> Tuple[Response, int]:
    supabase_url, service_key = _get_supabase_config()
    if not supabase_url or not service_key:
        return jsonify({"error": "Server configuration missing."}), 500

    token_val = str(public_token or "").strip()
    if not PUBLIC_TOKEN_RE.match(token_val):
        return jsonify({"error": "Task link not found."}), 404

    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    t_res = requests.get(
        f"{supabase_url}/rest/v1/tasks",
        params={"public_token": f"eq.{token_val}", "select": "id,form_id,assignee_id,status", "limit": "1"},
        headers=headers,
        timeout=10,
    )
    tasks = t_res.json() if t_res.ok and t_res.content else []
    if not tasks:
        return jsonify({"error": "Task link not found."}), 404
    task = tasks[0]

    # Verify form settings (shareable, active, allowMultiple)
    q_res = requests.get(
        f"{supabase_url}/rest/v1/form_questions",
        params={"form_id": f"eq.{task.get('form_id')}", "label": "eq.__form_settings__", "select": "options", "limit": "1"},
        headers=headers,
        timeout=10,
    )
    q_rows = q_res.json() if q_res.ok and q_res.content else []
    settings = {"isActive": True, "allowMultiple": True, "isShareable": True, "priority": "P1"}
    if q_rows:
        raw_meta = q_rows[0].get("options")[0] if isinstance(q_rows[0].get("options"), list) and q_rows[0].get("options") else q_rows[0].get("options")
        if isinstance(raw_meta, str) and raw_meta.startswith("__meta__:"):
            try:
                raw_meta = json.loads(raw_meta[9:])
            except Exception:
                raw_meta = None
        if isinstance(raw_meta, dict):
            settings["isActive"] = raw_meta.get("isActive", True) is not False
            settings["allowMultiple"] = raw_meta.get("allowMultiple", True) is not False
            settings["isShareable"] = raw_meta.get("isShareable", True) is not False
            settings["priority"] = "P2" if raw_meta.get("priority") == "P2" else "P1"

    if not settings["isShareable"]:
        return jsonify({"error": "This form is non-shareable. Please sign in to complete it."}), 403
    if settings["priority"] == "P2" and task.get("status") != "Completed":
        return jsonify({"error": "First response for this P2 task must be submitted in the app before the share link can be used."}), 403
    if not settings["isActive"]:
        return jsonify({"error": "This form is currently closed."}), 403
    if not settings["allowMultiple"] and task.get("status") == "Completed":
        return jsonify({"error": "This task has already been submitted."}), 409

    body = request.get_json(silent=True) or {}
    answers = body.get("answers")
    ans_err = _validate_answers_payload(answers)
    if ans_err:
        return jsonify({"error": ans_err}), 400

    dup_err = _check_duplicate_submission(supabase_url, headers, str(task.get("form_id") or ""), answers)
    if dup_err:
        return dup_err

    ins_res = requests.post(
        f"{supabase_url}/rest/v1/form_submissions",
        headers={**headers, "Prefer": "return=representation"},
        json={
            "form_id": task.get("form_id"),
            "task_id": task.get("id"),
            "submitted_by": task.get("assignee_id"),
            "answers": answers,
        },
        timeout=10,
    )
    if not ins_res.ok:
        return jsonify({"error": "Could not save task response."}), 500

    sub_rows = ins_res.json() if ins_res.content else []
    completed_at = (sub_rows[0].get("submitted_at") if sub_rows else None) or (datetime.utcnow().isoformat() + "Z")

    requests.patch(
        f"{supabase_url}/rest/v1/tasks",
        params={"id": f"eq.{task.get('id')}"},
        headers=headers,
        json={"status": "Completed", "completed_at": completed_at},
        timeout=10,
    )

    return jsonify({"submitted": True, "status": "Completed", "completed_at": completed_at}), 200


@app.route("/", defaults={"req_path": ""})
@app.route("/<path:req_path>")
def serve_spa(req_path: str) -> Response:
    clean = "/" + req_path.strip("/") if req_path.strip("/") else "/"
    target = (APP_DIR / req_path).resolve()

    if req_path and target.is_file() and APP_DIR in target.parents:
        resp = make_response(send_from_directory(APP_DIR, req_path))
        if req_path.endswith((".css", ".js", ".svg", ".png", ".jpg", ".webp")):
            resp.headers["Cache-Control"] = "public, max-age=60"
        else:
            resp.headers["Cache-Control"] = "no-cache"
        return resp

    if clean in SPA_ROUTES or clean.startswith("/t/"):
        resp = make_response(send_from_directory(APP_DIR, "index.html"))
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    not_found = APP_DIR / "404.html"
    if not_found.is_file():
        resp = make_response(send_from_directory(APP_DIR, "404.html"), 404)
        resp.headers["Cache-Control"] = "no-cache"
        return resp
    return make_response("Not Found", 404)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5500"))
    app.run(host="127.0.0.1", port=port, threaded=True)
