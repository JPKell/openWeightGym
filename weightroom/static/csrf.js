// The console's sign-in session asks every unsafe request for its CSRF token (suite AUTH-006).
// Loaded in the page head, before any other script, only while the console signs in through its issuer.
(() => {
  const token = document.querySelector('meta[name="csrf-token"]')?.content;
  if (!token) return;
  const unsafe = method => !['GET', 'HEAD', 'OPTIONS'].includes(String(method || 'GET').toUpperCase());
  const local = address => new URL(address, location.href).origin === location.origin;

  // fetch: same-origin unsafe requests carry the header.
  const send = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const method = init.method || (input instanceof Request ? input.method : 'GET');
    const address = input instanceof Request ? input.url : String(input);
    if (!unsafe(method) || !local(address)) return send(input, init);
    const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
    if (!headers.has('X-CSRF-Token')) headers.set('X-CSRF-Token', token);
    return send(input, {...init, headers});
  };

  // htmx requests carry the header too.
  document.addEventListener('htmx:configRequest', event => {
    if (unsafe(event.detail.verb)) event.detail.headers['X-CSRF-Token'] = token;
  });

  // A form a script made, sent the ordinary way, gets the field the server adds to its own forms.
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !unsafe(form.method) || form.elements.namedItem('csrf_token')) return;
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = 'csrf_token';
    field.value = token;
    form.append(field);
  }, true);
})();
