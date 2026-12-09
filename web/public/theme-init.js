// Apply the saved theme/locale before first paint (no flash of the wrong theme).
// Kept as an external file because the server's CSP forbids inline scripts (script-src 'self').
try {
  var t = localStorage.getItem('kp-theme') || 'system';
  var dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (dark) document.documentElement.classList.add('dark');
  var l = localStorage.getItem('kp-locale');
  if (l) document.documentElement.lang = l;
} catch (e) {}
