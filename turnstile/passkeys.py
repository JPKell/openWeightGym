"""Passkeys (WebAuthn): adding one to an account, and signing in with one instead of a password and a code.

A passkey belongs to a domain and works on that domain and the hosts under it. The sign-in page is usually the parent of the
issuer's host (`example.com` and `auth.example.com`), so the domain is the sign-in page's then, and a passkey also works on the
issuer's own form when that page is down. Only those two origins are accepted, not every host of the domain.

The device checks the person each time (a fingerprint, a face or a PIN), so a passkey is two factors in one. The protocol is
checked by the `webauthn` library; what is kept is in loadcoach/second_factors.py.
"""

from __future__ import annotations

import ipaddress
import json
import secrets
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

import webauthn
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from loadcoach.second_factors import SecondFactors

SECONDS = 300  # how long a person has to answer their device
MOST = 20  # passkeys one account may have
WRONG = "That passkey was not accepted. Try again, or sign in with your password."


class PasskeyRefused(Exception):
    """A passkey, or an answer about one, that does not hold. Its message may be shown."""


class Passkeys:
    """The passkey protocol, for the accounts of one store."""

    def __init__(self, factors: SecondFactors, issuer: Callable[[], str], page: Callable[[], str]) -> None:
        """`issuer` and `page` give the single sign-on addresses as they are set now."""
        self.factors, self.issuer, self.page = factors, issuer, page

    def place(self) -> tuple[str, list[str]] | None:
        """The domain passkeys belong to and the origins they may be used on, or None while there is none."""
        issuer, page = urlsplit(self.issuer() or ""), urlsplit(self.page() or "")
        if not issuer.hostname:
            return None
        ours = f"{issuer.scheme}://{issuer.netloc}"
        if not page.hostname:
            found = issuer.hostname, [ours]
        else:
            theirs = f"{page.scheme}://{page.netloc}"
            if page.hostname == issuer.hostname or issuer.hostname.endswith("." + page.hostname):
                found = page.hostname, list(dict.fromkeys((theirs, ours)))
            elif page.hostname.endswith("." + issuer.hostname):
                found = issuer.hostname, [theirs, ours]
            else:
                found = page.hostname, [theirs]
        try:
            ipaddress.ip_address(found[0])
        except ValueError:
            return found
        return None  # browsers make passkeys for names only

    def domain(self) -> str | None:
        """The domain passkeys belong to now, or None."""
        place = self.place()
        return place[0] if place else None

    def works_on(self, address: str) -> bool:
        """Whether a passkey may be used on the page at this address."""
        place, url = self.place(), urlsplit(address)
        return place is not None and f"{url.scheme}://{url.netloc}" in place[1]

    def needed(self) -> tuple[str, list[str]]:
        """The place, or the refusal when passkeys cannot be used here."""
        if place := self.place():
            return place
        raise PasskeyRefused("Passkeys need single sign-on with a host name.")

    @staticmethod
    def challenge_in(credential: object) -> bytes:
        """The challenge a browser's answer says it is for."""
        try:
            return base64url_to_bytes(json.loads(base64url_to_bytes(credential["response"]["clientDataJSON"]))["challenge"])  # type: ignore[index]
        except (KeyError, TypeError, ValueError):
            raise PasskeyRefused(WRONG) from None

    def start_adding(self, account: str, name: str) -> dict[str, Any]:
        """What the browser needs to make a passkey for this account."""
        domain, _ = self.needed()
        have = self.factors.passkeys(account, domain)
        if len(have) >= MOST:
            raise PasskeyRefused(f"An account may have {MOST} passkeys. Remove one first.")
        challenge = secrets.token_bytes(32)
        self.factors.expect(challenge, f"add:{account}", SECONDS)
        options = webauthn.generate_registration_options(
            rp_id=domain,
            rp_name=domain,
            user_id=account.encode(),
            user_name=name,
            user_display_name=name,
            challenge=challenge,
            timeout=SECONDS * 1000,
            authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED
            ),
            exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(one["id"])) for one in have],
        )
        return dict(json.loads(webauthn.options_to_json(options)))

    def add(self, account: str, credential: object, name: str) -> dict[str, Any]:
        """Check the browser's answer and keep the passkey it made."""
        domain, origins = self.needed()
        challenge = self.challenge_in(credential)
        if not self.factors.answered(challenge, f"add:{account}"):
            raise PasskeyRefused("This took too long or was already done. Start adding the passkey again.")
        try:
            made = webauthn.verify_registration_response(
                credential=credential,  # type: ignore[arg-type]
                expected_challenge=challenge,
                expected_rp_id=domain,
                expected_origin=origins,
                require_user_verification=True,
            )
        except Exception:  # noqa: BLE001 - malformed input reaches the library's parsers; whatever they raise, it is not a passkey
            raise PasskeyRefused("That passkey was not accepted. Try again.") from None
        identifier = bytes_to_base64url(made.credential_id)
        if self.factors.passkey(identifier):
            raise PasskeyRefused("This passkey is already added.")
        name = " ".join(name.split())[:60] or "Passkey"
        self.factors.add_passkey(account, identifier, domain, bytes_to_base64url(made.credential_public_key), made.sign_count, name)
        return {"id": identifier, "name": name}

    def start_sign_in(self, purpose: str) -> dict[str, Any]:
        """What the browser needs to ask for a passkey. It names no account: the person's device offers the ones it has."""
        domain, _ = self.needed()
        challenge = secrets.token_bytes(32)
        self.factors.expect(challenge, f"sign-in:{purpose}", SECONDS)
        options = webauthn.generate_authentication_options(
            rp_id=domain, challenge=challenge, timeout=SECONDS * 1000, user_verification=UserVerificationRequirement.REQUIRED
        )
        return dict(json.loads(webauthn.options_to_json(options)))

    def sign_in(self, purpose: str, credential: object) -> dict[str, Any]:
        """The passkey that answered, once its signature holds: its `account` and `name`."""
        domain, origins = self.needed()
        challenge = self.challenge_in(credential)
        if not self.factors.answered(challenge, f"sign-in:{purpose}"):
            raise PasskeyRefused("This took too long or was already used. Try the passkey again.")
        identifier = credential.get("id") if isinstance(credential, dict) else None
        found = self.factors.passkey(identifier) if isinstance(identifier, str) else None
        if found is None or found["domain"] != domain:
            raise PasskeyRefused("This passkey is not known here. It may have been removed: sign in with your password.")
        try:
            held = webauthn.verify_authentication_response(
                credential=credential,  # type: ignore[arg-type]
                expected_challenge=challenge,
                expected_rp_id=domain,
                expected_origin=origins,
                credential_public_key=base64url_to_bytes(found["public_key"]),
                credential_current_sign_count=found["counter"],
                require_user_verification=True,
            )
        except Exception:  # noqa: BLE001 - as above: whatever a malformed answer makes the library raise, it is refused
            raise PasskeyRefused(WRONG) from None
        if not self.factors.used_passkey(found["id"], found["counter"], held.new_sign_count):
            raise PasskeyRefused(WRONG)
        return found
