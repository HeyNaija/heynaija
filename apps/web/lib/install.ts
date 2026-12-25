/**
 * HeyNaija can still be installed from the browser's own menu or address bar (app/manifest.ts),
 * but the site does not suggest it: its links to the apps are for the Android and iPhone apps
 * (app/ui/get-the-apps.tsx). Left alone, Chrome on Android would show its own install bar at a
 * moment of its choosing, so this holds that bar back. It is a script in the page because the
 * `beforeinstallprompt` event often comes before React is running.
 */
export const installScript = `addEventListener('beforeinstallprompt',function(e){e.preventDefault()})`
