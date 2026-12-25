import { ANDROID_APP_URL, IPHONE_APP_URL } from '@/lib/app-links'
import { AppleIcon, GooglePlayIcon } from './icons'

/**
 * Where to get the Android and iPhone apps. Both are always shown: signed-out pages are
 * kept and given to everyone (docs/adr/0043), so they cannot depend on whose phone it is.
 * Plain links in the same tab, so a phone hands them to its store and leaves no empty tab.
 * Our own buttons, not the stores' badges: Apple's is only for apps on the App Store.
 */
export function GetTheApps() {
  return (
    <div>
      <div className="store-links">
        <a href={ANDROID_APP_URL} className="store-link">
          <GooglePlayIcon size={22} />
          <span><small>Android app on</small> <b>Google Play</b></span>
        </a>
        <a href={IPHONE_APP_URL} className="store-link">
          <AppleIcon size={24} />
          <span><small>iPhone app on</small> <b>TestFlight</b></span>
        </a>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">On iPhone, Apple asks you to get its TestFlight app first.</p>
    </div>
  )
}
