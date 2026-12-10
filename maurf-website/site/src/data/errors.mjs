// The common HTTP errors the host can serve its own page for (see public/.htaccess). 404 lives at /404.html,
// the others at /error/<code>/. `server` errors get a "Try again" button instead of blaming the link.
export const ERRORS = {
  400: { name: 'Bad request', title: 'That request came out tangled.', text: 'Your browser sent something the server could not read. A fresh start usually fixes it.' },
  401: { name: 'Unauthorized', title: 'This part needs a key.', text: 'This address needs a login that the public site does not have. Everything else on maurf.com is open to everyone.' },
  403: { name: 'Forbidden', title: 'This one is off limits.', text: 'The server understood the request but will not show this page. It may be private, or the link may point at a folder rather than a page.' },
  404: { name: 'Page not found', title: 'This page crawled off somewhere.', text: 'The link may be old or mistyped. One of these is probably what you were after:' },
  500: { name: 'Server error', title: 'Something broke on our side.', text: 'It is not you. The server hit a problem while building this page. Try again in a moment.', server: true },
  502: { name: 'Bad gateway', title: 'A server down the line fumbled it.', text: 'One server got a bad answer from another. This is usually over within a minute.', server: true },
  503: { name: 'Service unavailable', title: 'We are moulting. Back shortly.', text: 'maurf.com is being updated or is very busy right now. Give it a few minutes and try again.', server: true },
  504: { name: 'Gateway timeout', title: 'That took far too long.', text: 'A server waited for an answer that never came. Try again in a moment.', server: true },
};
