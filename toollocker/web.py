"""Caller-authorized web search and bounded citation fetches."""
import asyncio
from datetime import UTC, datetime
from html.parser import HTMLParser
import ipaddress
import json
from pathlib import Path
import re
import socket
from urllib.parse import urljoin

import httpx

from toollocker.servers import ToolProblem

MAX_BODY = 1024 * 1024
MAX_TEXT = 48_000
MAX_REDIRECTS = 4
DEADLINE = 12
BRAVE_SEARCH = 'https://api.search.brave.com/res/v1/web/search'
KEY_NAME = 'web_search_key'
TOOLS = [
    {'name': 'web_search', 'description': 'Search the web for sources. Returns titles, URLs and snippets.',
     'inputSchema': {'type': 'object', 'required': ['query'], 'additionalProperties': False, 'properties': {
         'query': {'type': 'string', 'minLength': 1, 'maxLength': 500},
         'limit': {'type': 'integer', 'minimum': 1, 'maximum': 20, 'default': 8}}}},
    {'name': 'web_fetch', 'description': 'Read a public page for citation. Returns its final URL, title and fetch time.',
     'inputSchema': {'type': 'object', 'required': ['url'], 'additionalProperties': False, 'properties': {
         'url': {'type': 'string', 'format': 'uri', 'maxLength': 2048}}}},
]
PUBLIC_TOOLS = [{**row, 'annotations': {'readOnlyHint': True, 'openWorldHint': True, 'network': 'internet'}}
                for row in TOOLS]


def web_url(text):
    """Parse an absolute HTTP URL without credentials, fragments or ambiguous authority."""
    if not isinstance(text, str) or not 1 <= len(text) <= 2048 or re.search(r'[\x00-\x20\x7f\\]', text):
        raise ToolProblem('Use a valid HTTP or HTTPS URL.')
    try:
        url = httpx.URL(text)
        if url.scheme not in ('http', 'https') or not url.host or url.userinfo or '%' in url.host:
            raise ValueError()
        return url.copy_with(fragment=None)
    except (httpx.InvalidURL, ValueError):
        raise ToolProblem('Use a valid HTTP or HTTPS URL without credentials.') from None


def public_address(address):
    """Accept only globally routable unicast addresses with no embedded IPv4 route."""
    parsed = ipaddress.ip_address(address)
    return (parsed.is_global and not parsed.is_multicast and not parsed.is_reserved
            and (parsed.version == 4 or not any((parsed.ipv4_mapped, parsed.sixtofour, parsed.teredo))
                 and parsed not in ipaddress.ip_network('64:ff9b::/96')))


async def pinned_url(url):
    """Resolve a public destination and return the exact address the HTTP client may connect to."""
    port = url.port or (443 if url.scheme == 'https' else 80)
    try:
        found = await asyncio.get_running_loop().getaddrinfo(url.raw_host.decode(), port, type=socket.SOCK_STREAM)
        addresses = list(dict.fromkeys(row[4][0] for row in found))
        if not addresses or not all(public_address(address) for address in addresses):
            raise ToolProblem('Web fetch requires a public address.')
        return url.copy_with(host=addresses[0]), url.raw_host.decode()
    except (OSError, ValueError):
        raise ToolProblem('The public web address could not be resolved.') from None


async def bounded_body(reply):
    """Read a fixed byte budget without decompressing untrusted responses."""
    if reply.headers.get('content-encoding', 'identity').lower() != 'identity':
        raise ToolProblem('The web service returned an unsupported content encoding.')
    if reply.is_stream_consumed:  # HTTPX in-process test responses may already be in memory
        if len(reply.content) > MAX_BODY:
            raise ToolProblem('The web response exceeds 1 MiB.')
        return reply.content
    data = bytearray()
    async for chunk in reply.aiter_raw():
        if len(data) + len(chunk) > MAX_BODY:
            raise ToolProblem('The web response exceeds 1 MiB.')
        data.extend(chunk)
    return data


class ReadableHTML(HTMLParser):
    """Extract visible text and the title without processing scripts or loading resources."""
    hidden = frozenset(('head', 'script', 'style', 'template', 'noscript', 'svg', 'nav', 'footer'))
    blocks = frozenset(('br', 'div', 'p', 'li', 'article', 'section', 'main', 'h1', 'h2', 'h3', 'tr'))

    def __init__(self):
        """Track text, title and the nesting of omitted elements."""
        super().__init__(convert_charrefs=True)
        self.text, self.title, self.omitted = [], [], []
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        """Insert line breaks at block boundaries and suppress hidden subtrees."""
        if tag in self.hidden:
            self.omitted.append(tag)
        if tag == 'title':
            self.in_title = True
        if tag in self.blocks and not self.omitted:
            self.text.append('\n')

    def handle_endtag(self, tag):
        """Close suppressed elements and preserve block boundaries."""
        if tag == 'title':
            self.in_title = False
        if tag in self.omitted:
            while self.omitted.pop() != tag:
                pass
        if tag in self.blocks and not self.omitted:
            self.text.append('\n')

    def handle_data(self, data):
        """Retain title text and visible page text."""
        if self.in_title:
            self.title.append(data)
        elif not self.omitted:
            self.text.append(data)


def readable(data, mime, encoding):
    """Decode the permitted textual representation and normalize visible whitespace."""
    try:
        text = data.decode(encoding or 'utf-8', errors='replace')
    except LookupError:
        text = data.decode('utf-8', errors='replace')
    title = ''
    if mime != 'text/plain':
        parser = ReadableHTML()
        parser.feed(text)
        parser.close()
        title = ' '.join(''.join(parser.title).split())[:500]
        text = ''.join(parser.text)
    text = '\n'.join(line for row in text.splitlines() if (line := ' '.join(row.split())))
    return title, text[:MAX_TEXT]


class WebTools:
    """An in-process MCP tool server with live provider settings."""
    name = 'web'
    level = 'normal'
    tools = PUBLIC_TOOLS

    def __init__(self, settings, key, client=httpx.AsyncClient):
        """Bind a settings reader and its write-only provider credential."""
        self.settings, self.key, self.client = settings, Path(key), client

    def ready(self):
        """Report whether the selected provider has the required configuration."""
        provider, address = self.settings()
        return bool(provider == 'searxng' and address or provider == 'hosted' and self.credential())

    def credential(self):
        """Read only the configured provider key, treating an absent or invalid key as disabled."""
        from loadcoach.setting_catalog import validate
        try:
            value = self.key.read_text().strip()
            return validate('toollocker', KEY_NAME, value)
        except (OSError, UnicodeError, ValueError):
            return ''

    def key_status(self):
        """Return only presence and change time for the private hosted credential."""
        try:
            changed = datetime.fromtimestamp(self.key.stat().st_mtime, UTC).isoformat()
        except FileNotFoundError:
            changed = None
        return {'saved': changed is not None, 'changed': changed}

    def change_key(self, operation, value):
        """Validate a write-only credential action and apply it atomically."""
        from loadcoach.setting_catalog import validate
        from voice.telephone_keys import atomic_secret

        validate('toollocker', KEY_NAME, value)
        if operation == 'remove':
            self.key.unlink(missing_ok=True)
        elif operation != 'save':
            raise ValueError('Choose save or remove.')
        elif value:
            atomic_secret(self.key, value)

    async def search(self, arguments):
        """Request one bounded page from the selected provider and return normalized results."""
        query, limit = arguments.get('query'), arguments.get('limit', 8)
        if (arguments.keys() - {'query', 'limit'} or not isinstance(query, str) or not query.strip()
                or len(query) > 500 or type(limit) is not int or not 1 <= limit <= 20):
            raise ToolProblem('Search takes a query of 1–500 characters and an optional limit of 1–20.')
        provider, address = self.settings()
        if provider == 'searxng':
            url, params, auth = address.rstrip('/') + '/search', {'q': query, 'format': 'json'}, {}
        else:
            key = self.credential()
            if provider != 'hosted' or not key:
                raise ToolProblem('Web search is unavailable.')
            url, params, auth = BRAVE_SEARCH, {'q': query, 'count': limit, 'text_decorations': 'false'}, {
                'X-Subscription-Token': key}
        async with self.client(trust_env=False, follow_redirects=False) as client:
            async with client.stream('GET', url, params=params, headers={
                    'Accept': 'application/json', 'Accept-Encoding': 'identity', **auth}) as reply:
                reply.raise_for_status()
                data = json.loads(await bounded_body(reply))
        if not isinstance(data, dict):
            raise ToolProblem('The search provider returned an invalid result.')
        if provider == 'hosted':
            data = data.get('web', {})
        results = data.get('results', []) if isinstance(data, dict) else []
        listed = []
        for row in results if isinstance(results, list) else ():
            if not isinstance(row, dict):
                continue
            try:
                target = web_url(row.get('url'))
            except ToolProblem:
                continue
            listed.append({'url': str(target), 'title': str(row.get('title') or '')[:500],
                           'snippet': str(row.get('content' if provider == 'searxng' else 'description') or '')[:1500]})
            if len(listed) >= limit:
                break
        return {'results': listed}

    async def fetch(self, arguments):
        """Fetch public text, checking each destination and pinning DNS through connection setup."""
        if arguments.keys() != {'url'}:
            raise ToolProblem('Fetch takes one public URL.')
        url = web_url(arguments['url'])
        for _ in range(MAX_REDIRECTS + 1):
            destination, hostname = await pinned_url(url)
            # A new connection per hop keeps one hostname's TLS session from crossing into another.
            async with self.client(trust_env=False, follow_redirects=False) as client:
                async with client.stream('GET', destination, headers={'Host': url.netloc.decode(), 'Accept-Encoding': 'identity'},
                                         extensions={'sni_hostname': hostname}) as reply:
                    if reply.status_code in (301, 302, 303, 307, 308):
                        if not (location := reply.headers.get('location')):
                            raise ToolProblem('The web page returned a redirect without a target.')
                        url = web_url(urljoin(str(url), location))
                        continue
                    reply.raise_for_status()
                    mime = reply.headers.get('content-type', '').split(';')[0].strip().lower()
                    if mime not in ('text/html', 'application/xhtml+xml', 'text/plain'):
                        raise ToolProblem('Web fetch accepts only HTML and plain text.')
                    title, text = readable(await bounded_body(reply), mime, reply.encoding)
                    return {'url': str(url), 'title': title, 'text': text,
                            'fetched_at': datetime.now(UTC).isoformat()}
        raise ToolProblem('The page exceeded the web redirect limit.')

    async def call(self, tool, arguments, timeout):
        """Run a recognized tool within one shared deadline, returning citation-ready MCP data."""
        if not self.ready():
            raise ToolProblem('Web research is unavailable.')
        try:
            async with asyncio.timeout(min(timeout, DEADLINE)):
                result = await (self.search(arguments) if tool == 'web_search' else self.fetch(arguments))
        except (TimeoutError, httpx.HTTPError, ValueError):
            raise ToolProblem('The web service could not return a usable response.') from None
        return {'content': [{'type': 'text', 'text': json.dumps(result, ensure_ascii=False)}],
                'structuredContent': result}
