// Runs before the page paints, so a saved light theme does not flash dark first.
// It is a file rather than an inline script because the page's content security policy allows no inline code.
try {
  if (localStorage.getItem('prism-theme') === 'light') document.documentElement.dataset.theme = 'light';
} catch (e) {
  // storage is blocked: the page stays on the dark theme
}
