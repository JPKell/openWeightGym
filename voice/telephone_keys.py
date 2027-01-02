"""Owner-only, atomic, write-only telephone credentials, read on every use."""

import json
import os
from pathlib import Path
import re
import tempfile
from datetime import datetime, timezone


def atomic_secret(path: Path, value: str) -> None:
    """Install a complete 0600 secret without exposing a partially written credential."""
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor, pending = tempfile.mkstemp(prefix='.telephone-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(value + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(pending, path)
    finally:
        Path(pending).unlink(missing_ok=True)


class CredentialValidation(ValueError):
    """A fixed, secret-free explanation safe to show beside credential fields."""


class TelephoneKeys:
    """Keep credentials out of settings, templates, logs and API responses."""

    def __init__(self, folder):
        """Bind telephone credentials to their owning private key directory."""
        self.folder = Path(folder)

    def path(self, kind):
        """Resolve only a supported telephone credential or its legacy file reference."""
        if kind not in ('token', 'api'):
            raise ValueError('Choose auth token or API key.')
        if kind == 'token' and self.references().get('token_file'):
            return Path(self.references()['token_file'])
        return self.folder / ('voice-twilio.key' if kind == 'token' else 'voice-twilio-api.key')

    def references(self):
        """Read saved legacy credential references, treating missing or invalid metadata as empty."""
        try:
            value = json.loads((self.folder / 'voice-twilio-source.json').read_text())
            return value if isinstance(value, dict) else {}
        except (FileNotFoundError, ValueError):
            return {}

    def import_legacy(self, legacy, base_url, account):
        """Retain existing machine credential references only after their files are present."""
        if not Path(legacy['token_file']).is_file() or not Path(legacy['key_file']).is_file():
            raise ValueError('Restore the machine-file telephone credentials before importing.')
        atomic_secret(self.folder / 'voice-twilio-source.json', json.dumps({
            'token_file': str(Path(legacy['token_file']).resolve()), 'account_keys': {account: str(Path(legacy['key_file']).resolve())},
            'base_url': base_url, 'account_sid': legacy['account_sid'],
            'webhook_url': legacy['webhook_url'], 'stream_url': legacy['stream_url']}))

    def account_path(self, account):
        """Resolve an app-account key through saved references or its private key filename."""
        return Path(self.references().get('account_keys', {}).get(account) or self.folder / (account + '.key'))

    def read(self, kind):
        """Read a telephone credential, returning empty text when it is absent."""
        try:
            return self.path(kind).read_text().strip()
        except FileNotFoundError:
            return ''

    def status(self):
        """Expose credential presence and modification times without their values."""
        result = {}
        for kind in ('token', 'api'):
            try:
                result[kind] = {'saved': True, 'changed': datetime.fromtimestamp(self.path(kind).stat().st_mtime, timezone.utc).isoformat()}
            except FileNotFoundError:
                result[kind] = {'saved': False, 'changed': None}
        return result

    def save(self, token='', api_sid='', api_secret=''):
        # Validate all supplied fields before changing either credential.
        """Validate and save telephone credentials through private atomic files."""
        for label, value in (('Auth token', token), ('API key secret', api_secret)):
            if not isinstance(value, str) or (value and (len(value) > 8192 or any(not 33 <= ord(char) <= 126 for char in value))):
                raise CredentialValidation(f'{label} must contain no spaces or control characters and at most 8192 characters.')
        if not isinstance(api_sid, str) or (api_sid and not re.fullmatch(r'SK[0-9a-fA-F]{32}', api_sid)):
            raise CredentialValidation('API key SID must be SK followed by 32 hexadecimal characters.')
        if bool(api_sid) != bool(api_secret):
            raise CredentialValidation('Enter both the API key SID and secret, or leave both empty to keep the saved key.')
        if token:
            atomic_secret(self.path('token'), token)
        if api_secret:
            atomic_secret(self.path('api'), json.dumps({'sid': api_sid, 'secret': api_secret}))

    def remove(self, kind):
        """Remove only the selected telephone credential."""
        self.path(kind).unlink(missing_ok=True)
