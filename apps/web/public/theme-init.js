// Theme + text-size bootstrap: runs before first paint to avoid a flash
// of the wrong theme or text size. External file (not inline) so CSP
// script-src needs no unsafe-inline.
(() => {
  try {
    const stored = localStorage.getItem('quillhive_theme');
    const theme = stored === 'dark' || stored === 'light'
      ? stored
      : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.classList.add(theme);
    // Text size (Settings → Appearance): qh_text_size holds JSON
    // {value, userId, synced} (lib/textSizePref.ts); index.css turns
    // data-text-size into the root font-size scale.
    let textSize = 'default';
    try {
      const raw = localStorage.getItem('qh_text_size');
      let value = raw;
      try {
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') value = parsed.value;
      } catch { /* plain-string value */ }
      if (['small', 'default', 'large', 'extra-large'].includes(value)) textSize = value;
    } catch { /* keep default */ }
    document.documentElement.dataset.textSize = textSize;
  } catch {
    document.documentElement.classList.add('light');
    document.documentElement.dataset.textSize = 'default';
  }
})();
