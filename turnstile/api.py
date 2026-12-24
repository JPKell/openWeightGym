"""Turnstile's `/owg` JSON request bodies as Pydantic models (migration plan phase 7, step 2).

Each model names the fields one handler accepts. The handlers still read their own bodies and refuse any
other field with their own message, as they did with a literal set of names, so every answer is unchanged.
Every field is `Any`, because each handler checks its own values and answers with its own 400 message;
a typed field here would refuse what is accepted today. The models keep the field lists in one place, and
`turnstile/api_contract.py` reads them for the app-builder brief and the public OpenAPI document.

`/v1` bodies come later (the plan's "/v1 last").
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Body(BaseModel):
    """A JSON object with only the fields its model names."""

    model_config = ConfigDict(extra="forbid")


def names(shape: type[Body]) -> set[str]:
    """The field names a body may set, as a client spells them (a field's alias where it has one)."""
    return {field.alias or name for name, field in shape.model_fields.items()}


# ---- single sign-on: the sign-in page and the person's own account ----------------------------------------


class SignIn(Body):
    """POST /owg/sso/challenges/{challenge}/sign-in: the sign-in page signs a person in."""

    name: Any = None
    password: Any = None
    code: Any = None
    new_password: Any = None


class OwnPassword(Body):
    """POST /owg/account/password: change one's own password."""

    password: Any = None
    new_password: Any = None


class OwnSecondStep(Body):
    """POST /owg/account/second-step: set up, confirm or remove one's own authenticator."""

    action: Any = None
    password: Any = None
    code: Any = None


# ---- single sign-on: the issuer's calls (internal, signed by Weight Room) ---------------------------------


class SsoAuthorize(Body):
    """POST /owg/sso/authorize: start or continue an authorization request."""

    params: Any = None
    session: Any = None
    flow: Any = None


class SsoResume(Body):
    """POST /owg/sso/resume: continue after the sign-in page."""

    challenge: Any = None
    flow: Any = None


class SsoConsent(Body):
    """POST /owg/sso/consent: the person's answer on the consent page."""

    challenge: Any = None
    flow: Any = None
    allow: Any = None


class SsoEndSession(Body):
    """POST /owg/sso/end-session: sign out of the issuer and its apps."""

    session: Any = None
    params: Any = None


class SsoTicket(Body):
    """POST /owg/sso/adopt and /owg/sso/console/redeem: exchange a one-time ticket."""

    ticket: Any = None


class SsoConsole(Body):
    """POST /owg/sso/console: a ticket for the console from an issuer session."""

    session: Any = None


# ---- single sign-on: app registrations and access (account managers) -------------------------------------


class SsoApp(Body):
    """POST /owg/sso/apps/{name}: register an account as an app, or change its registration."""

    title: Any = None
    kind: Any = None
    redirects: Any = None
    logout_redirects: Any = None
    trusted: Any = None
    sign_in_page: Any = None
    groups: Any = None
    models: Any = None
    enabled: Any = None
    offline: Any = None
    home: Any = None
    icon: Any = None
    description: Any = None


class AppAccess(Body):
    """POST /owg/sso/access/accounts/{name} and /groups/{name}: the apps an account or group may use."""

    apps: Any = None


# ---- extractions and the classifier tool -----------------------------------------------------------------


class Extraction(Body):
    """POST /owg/extractions: an extraction specification (also a preset's `spec`)."""

    asset_id: Any = None
    task: Any = None
    model: Any = None
    node: Any = None
    output_format: Any = None
    instructions: Any = None
    detail: Any = None
    schema_: Any = Field(None, alias="schema")  # `schema` is a BaseModel attribute
    keep_breaks: Any = None
    mark_unclear: Any = None
    temporary: Any = None
    retry_of: Any = None


class ExtractionUpload(Body):
    """POST /owg/extraction-assets as JSON: a source image's name and base64 data, both required."""

    name: Any = None
    data: Any = None


class ExtractionPreset(Body):
    """POST /owg/extraction-presets: save a named specification; both fields are required."""

    name: Any = None
    spec: Any = None


class ExtractionReview(Body):
    """PATCH /owg/extractions/{id}/review: corrections against the expected revision; all fields required."""

    revision: Any = None
    data: Any = None
    reviewed: Any = None


class ClassifierTool(Body):
    """POST /owg/classifier-tools/classify: a delegated Classifier call (internal, signed)."""

    arguments: Any = None
    sensitivity: Any = None


# The routes each model describes in Turnstile's OpenAPI document, as (METHOD, path) in Starlette's path syntax.
BODIES: dict[tuple[str, str], type[Body]] = {
    ("POST", "/owg/sso/challenges/{challenge}/sign-in"): SignIn,
    ("POST", "/owg/sso/authorize"): SsoAuthorize,
    ("POST", "/owg/sso/resume"): SsoResume,
    ("POST", "/owg/sso/consent"): SsoConsent,
    ("POST", "/owg/sso/end-session"): SsoEndSession,
    ("POST", "/owg/sso/adopt"): SsoTicket,
    ("POST", "/owg/sso/console"): SsoConsole,
    ("POST", "/owg/sso/console/redeem"): SsoTicket,
    ("POST", "/owg/sso/apps/{name}"): SsoApp,
    ("POST", "/owg/sso/access/accounts/{name}"): AppAccess,
    ("POST", "/owg/sso/access/groups/{name}"): AppAccess,
    ("POST", "/owg/account/password"): OwnPassword,
    ("POST", "/owg/account/second-step"): OwnSecondStep,
    ("POST", "/owg/extraction-assets"): ExtractionUpload,
    ("POST", "/owg/extraction-presets"): ExtractionPreset,
    ("POST", "/owg/extractions"): Extraction,
    ("PATCH", "/owg/extractions/{job}/review"): ExtractionReview,
    ("POST", "/owg/classifier-tools/classify"): ClassifierTool,
}
