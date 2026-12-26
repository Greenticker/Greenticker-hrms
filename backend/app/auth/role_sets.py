"""
Role lists bound to a module of the role matrix (app/auth/module_access.py).

The code says which roles may do what (e.g. HR and Finance prepare payroll). Those lists are the
defaults. The permissions set in Admin > Roles change them at check time, per module and role:

  NO_ACCESS   the role is removed from every check of the module
  READ_ONLY   the role is removed from the module's changes and added to its views
  READ_WRITE  the role is added to the module's views and changes

A role with no setting for the module keeps exactly the access the code gives it. A check marked
grant=False (an approval step of a maker-checker flow) can lose roles but never gains them, so a
setting cannot let one person both prepare and approve. Fixed lists (fixed(...)) ignore settings:
user and role administration, system configuration.

Whether a check is a view or a change follows the HTTP method of the request (GET is a view).
"""

from contextvars import ContextVar
from typing import Iterable, Optional

ACCESS_LEVELS = ("READ_WRITE", "READ_ONLY", "NO_ACCESS")

_method: ContextVar[Optional[str]] = ContextVar("request_method", default=None)


def set_request_method(method: Optional[str]):
    return _method.set(method)


def reset_request_method(token) -> None:
    _method.reset(token)


def mode_of(method: Optional[str]) -> str:
    return "write" if method and method.upper() not in ("GET", "HEAD", "OPTIONS") else "read"


def request_mode() -> str:
    return mode_of(_method.get())


def role_settings() -> dict:
    """module -> {role: READ_WRITE | READ_ONLY | NO_ACCESS}, as set in Admin > Roles."""
    try:
        from app.stores.modules_store import modules_store
        return ((modules_store.systemSettings.get("settings") or {}).get("rolePermissions")) or {}
    except Exception:  # noqa: BLE001
        return {}


def role_setting(module: Optional[str], role: Optional[str]) -> Optional[str]:
    if not module or not role:
        return None
    access = (role_settings().get(module) or {}).get(role)
    return access if access in ACCESS_LEVELS else None


def module_allows(module: Optional[str], roles: Iterable[str], role: Optional[str], mode: str, grant: bool = True) -> bool:
    """Does `role` pass a check that lists `roles` for `module`, once the role settings apply?"""
    listed = role in tuple(roles)
    setting = role_setting(module, role)
    if setting is None:
        return listed
    if setting == "NO_ACCESS" or (setting == "READ_ONLY" and mode == "write"):
        return False
    return listed or grant


class ModuleRoles(tuple):
    """A role list (the default) bound to a module. `role in it` applies the role settings, for the
    mode given (read / write) or else the current request's method. Iterating or adding gives the
    default roles."""

    def __new__(cls, module: str, roles: Iterable[str], mode: Optional[str] = None, grant: bool = True):
        obj = super().__new__(cls, tuple(roles))
        obj.module, obj.mode, obj.grant = module, mode, grant
        return obj

    def allows(self, role: Optional[str], mode: Optional[str] = None) -> bool:
        return module_allows(self.module, tuple(self), role, mode or self.mode or request_mode(), self.grant)

    def __contains__(self, role) -> bool:  # type: ignore[override]
        return self.allows(role)

    def __add__(self, other):  # type: ignore[override]
        # Extending a bound list keeps its module, mode and approval flag.
        return ModuleRoles(self.module, tuple(self) + tuple(other), self.mode, self.grant)

    def __repr__(self) -> str:
        return f"ModuleRoles({self.module!r}, {tuple(self)!r})"


class Fixed(tuple):
    """Roles that the role settings never change."""


def module_roles(module: str, roles: Iterable[str], mode: Optional[str] = None, grant: bool = True) -> ModuleRoles:
    return ModuleRoles(module, roles, mode, grant)


def fixed(*roles: str) -> Fixed:
    return Fixed(roles)


def check_roles(role: Optional[str], allowed: tuple, method: Optional[str], module: Optional[str] = None) -> bool:
    """require_role's test. `allowed` holds role names and role lists; plain names and plain lists
    count for `module` (the route file's module), bound lists for their own, fixed lists for none."""
    mode = mode_of(method)
    plain: list = []
    for item in allowed:
        if isinstance(item, ModuleRoles):
            if item.allows(role, mode):
                return True
        elif isinstance(item, Fixed):
            if role in tuple(item):
                return True
        elif isinstance(item, str):
            plain.append(item)
        else:
            plain.extend(item)
    if not plain:
        return False
    return module_allows(module, plain, role, mode) if module else role in plain


def blocked_by_setting(role: Optional[str], allowed: tuple, method: Optional[str], module: Optional[str] = None) -> Optional[tuple]:
    """(module, setting) when the role would pass by default but a setting in Admin > Roles took the access away."""
    mode = mode_of(method)
    plain: list = []
    for item in allowed:
        if isinstance(item, ModuleRoles):
            if role in tuple(item) and not item.allows(role, mode):
                return item.module, role_setting(item.module, role)
        elif isinstance(item, Fixed):
            continue
        elif isinstance(item, str):
            plain.append(item)
        else:
            plain.extend(item)
    if module and role in plain and not module_allows(module, plain, role, mode):
        return module, role_setting(module, role)
    return None


def role_names(allowed: tuple) -> list:
    out: list = []
    for item in allowed:
        for r in ((item,) if isinstance(item, str) else tuple(item)):
            if r not in out:
                out.append(r)
    return out
