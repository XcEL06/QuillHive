// Theme bootstrap: runs before first paint to avoid a flash of the wrong
// theme. External file (not inline) so CSP script-src needs no unsafe-inline.
(() => {
  try {
    const stored = localStorage.getItem('quillhive_theme');
    const theme = stored === 'dark' || stored === 'light'
      ? stored
      : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.classList.add(theme);
  } catch {
    document.documentElement.classList.add('light');
  }
})();
