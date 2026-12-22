// Runs before first paint so the page never flashes the wrong theme.
(() => {
  let t = new URLSearchParams(location.search).get('theme');
  try {
    t = t || JSON.parse(localStorage.getItem('tidewire:theme'));
  } catch {
    /* storage blocked */
  }
  if (t !== 'day' && t !== 'night') t = matchMedia('(prefers-color-scheme: light)').matches ? 'day' : 'night';
  document.documentElement.dataset.theme = t;
})();
