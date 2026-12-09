// The reader's theme, applied before the page is drawn (docs/adr/0042). build.mjs
// builds it into public/theme.js, which <head> loads without `defer`: the CSP allows
// no inline script, and a deferred one would show the device's theme first.
//
// The page follows the device's light or dark setting (style.css). The theme button
// (client.ts) can choose the other one; the choice is kept in this browser under
// the same key as the web app's, `hn-theme`, and set here as data-theme on <html>.

try {
  const chosen = localStorage.getItem('hn-theme')
  if (chosen === 'light' || chosen === 'dark') document.documentElement.dataset.theme = chosen
} catch {
  // No storage (some private windows): the page follows the device.
}
