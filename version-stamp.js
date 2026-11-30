/* The version stamp (BUILD-STANDARDS.md, CN-008): at the foot of the left menu, when this page was published and a
   fingerprint of it, so anyone can tell which version they have. GitHub Pages gives each page's publish time
   (Last-Modified); the fingerprint is the start of the SHA-256 of the page exactly as it was served. Fills every
   element marked data-version-stamp; quietly does nothing if the page can't be read again. */
(function () {
  function fill(text) { document.querySelectorAll('[data-version-stamp]').forEach(function (el) { el.textContent = text; el.title = 'The version of this page you have open'; }); }
  function run() {
    if (!document.querySelector('[data-version-stamp]') || !window.crypto || !crypto.subtle) return;
    fetch(location.pathname, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) return;
      var when = r.headers.get('last-modified');
      return r.arrayBuffer().then(function (buf) { return crypto.subtle.digest('SHA-256', buf); }).then(function (h) {
        var hex = Array.prototype.map.call(new Uint8Array(h).slice(0, 4), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('').slice(0, 7);
        var d = when ? new Date(when) : new Date(document.lastModified);
        fill('Version ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ' \u00b7 ' + hex);
      });
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
