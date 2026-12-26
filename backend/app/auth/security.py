import time
from typing import Callable, Optional

import bcrypt
import jwt
from fastapi import Request

from app.auth.rbac import has_permission
from app.auth.role_sets import check_roles, role_names
from app.config import JWT_EXPIRES_SECONDS, JWT_SECRET
from app.errors import ApiError
from app.stores.db_store import db_store


READ_ONLY_ROLES = ("AUDITORS",)
READ_ONLY_ALLOWED_WRITES = ("/auth/", "/notifications", "/ai/chat", "/audit/reviews")


def generate_token(user: dict, idle_minutes: Optional[int] = None, session_start: Optional[int] = None) -> str:
    """Tokens expire after the idle timeout; the app refreshes them while the user is active
    (/auth/refresh), never beyond the maximum session length counted from `sst`."""
    now = int(time.time())
    payload = {
        "userId": user["_id"],
        "email": user.get("email"),
        "role": user.get("role"),
        "organizationId": user.get("organizationId"),
        "iat": now,
        "sst": session_start or now,
        "exp": now + (idle_minutes * 60 if idle_minutes else JWT_EXPIRES_SECONDS),
    }
    if user.get("actingAs") == "EMPLOYEE":
        payload["act"] = "EMPLOYEE"
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


# Everyone but the Super Admin is also an employee: a person with a role (HR, Finance, ...) and an
# employee record can switch to the Employee view, where they have exactly an employee's access.
NO_EMPLOYEE_VIEW = ("SUPER_ADMIN", "EMPLOYEE")


def can_act_as_employee(user: dict) -> bool:
    return bool(user.get("employeeId")) and user.get("role") not in NO_EMPLOYEE_VIEW


class ActingUser(dict):
    """The signed-in user in the Employee view: role EMPLOYEE for every access check, while
    changes the app makes to the account (password, flags, ...) still reach the stored user."""
    _OWN = ("role", "baseRole", "actingAs")

    def __init__(self, stored: dict):
        super().__init__(stored)
        self._stored = stored
        dict.__setitem__(self, "baseRole", stored.get("role"))
        dict.__setitem__(self, "actingAs", "EMPLOYEE")
        dict.__setitem__(self, "role", "EMPLOYEE")

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        if key not in self._OWN:
            self._stored[key] = value

    def pop(self, key, *default):
        if key not in self._OWN:
            self._stored.pop(key, None)
        return super().pop(key, *default)

    def update(self, *args, **kwargs):
        for k, v in dict(*args, **kwargs).items():
            self[k] = v

    def setdefault(self, key, default=None):
        if key not in self:
            self[key] = default
        return self[key]


def verify_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


def compare_password(plain: str, hashed: str) -> bool:
    try:
        # bcrypt only uses the first 72 bytes; newer versions raise instead of truncating.
        return bcrypt.checkpw(plain.encode("utf-8")[:72], (hashed or "").encode("utf-8"))
    except ValueError:
        return False


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode("utf-8")[:72], bcrypt.gensalt(10)).decode("utf-8")


def require_auth(request: Request) -> dict:
    """FastAPI dependency: the authenticated, active user (request.state.user)."""
    auth_header = request.headers.get("authorization")
    if not auth_header or not auth_header.startswith("Bearer "):
        raise ApiError(401, "Authentication required. No token provided.")

    parts = auth_header.split(" ")
    decoded = verify_token(parts[1] if len(parts) > 1 else "")
    if not decoded:
        raise ApiError(401, "Invalid or expired authentication token.")

    user = db_store.find_user_by_id(decoded.get("userId"))
    if not user or not user.get("isActive"):
        raise ApiError(401, "User not found or account deactivated.")
    emp = db_store.employees.get(user.get("employeeId") or "") or {}
    if emp.get("status") in ("EXITED", "TERMINATED"):
        raise ApiError(401, "Your access ended on your last working day.")
    if user.get("mustChangePassword") and "/auth/" not in request.url.path:
        raise ApiError(403, "Your password has expired. Change it to continue.", code="PASSWORD_EXPIRED")

    if decoded.get("act") == "EMPLOYEE" and can_act_as_employee(user):
        user = ActingUser(user)

    # Auditors are read-only everywhere: any change through the API is refused, whatever the
    # endpoint's own role checks say. Only signing in/out, marking notifications read and the
    # AI assistant (questions only) are allowed.
    if user.get("role") in READ_ONLY_ROLES and request.method not in ("GET", "HEAD", "OPTIONS"):
        path = request.url.path
        if not any(marker in path for marker in READ_ONLY_ALLOWED_WRITES):
            raise ApiError(403, "Auditors have read-only access. This action is not permitted.")

    request.state.user = user
    request.state.jwt_payload = decoded
    return user


def require_permission(permission: str) -> Callable:
    def dependency(request: Request) -> dict:
        user = require_auth(request)
        if not has_permission(user.get("role"), permission):
            raise ApiError(403, f"Access Denied. Role '{user.get('role')}' lacks permission: '{permission}'")
        return user

    return dependency


def require_role(*allowed_roles, module: Optional[str] = None) -> Callable:
    """FastAPI dependency: the signed-in user, if their role is allowed. Each argument is a role or
    a role list. Plain roles and lists count for `module` and bound lists (role_sets.ModuleRoles)
    for theirs, so the role permissions set in Admin > Roles apply; fixed lists ignore them."""
    def dependency(request: Request) -> dict:
        user = require_auth(request)
        if not check_roles(user.get("role"), allowed_roles, request.method, module):
            from app.auth.role_sets import blocked_by_setting
            blocked = blocked_by_setting(user.get("role"), allowed_roles, request.method, module)
            if blocked:
                # Allowed by default, but Admin > Roles & permissions changed it: say so instead of listing roles
                mod, setting = blocked
                try:
                    from app.routes.admin import MODULE_LABELS, ROLE_LABELS
                except Exception:  # noqa: BLE001
                    MODULE_LABELS, ROLE_LABELS = {}, {}
                what = "read-only access" if setting == "READ_ONLY" else "no access"
                raise ApiError(403, f"{ROLE_LABELS.get(user.get('role'), user.get('role'))} has {what} to "
                                    f"{MODULE_LABELS.get(mod, (mod or '').replace('_', ' '))} (set in Admin > Roles & permissions). "
                                    "Ask the Super Admin or the Admin to change it.")
            raise ApiError(
                403,
                f"Access Denied. Requires one of [{', '.join(role_names(allowed_roles))}]. Current role: {user.get('role')}",
            )
        return user

    return dependency
