import { ANDROID_APP_URL, IPHONE_APP_URL } from '@/lib/app-links'
import { PhoneIcon } from './icons'

/**
 * Where to get the Android and iPhone apps. Both are always shown: signed-out pages are
 * kept and given to everyone (docs/adr/0043), so they cannot depend on whose phone it is.
 * Plain links in the same tab, so a phone hands them to its store and leaves no empty tab.
 *
 * The first is Google's own badge, which its rules say not to change or crop, and to keep a
 * quarter of its height clear all round. The second has no Apple logo on purpose: Apple allows
 * its logo here only inside the App Store badge, which is for apps on the App Store.
 * https://play.google.com/intl/en_us/badges/
 * https://developer.apple.com/app-store/marketing/guidelines/
 */
export function GetTheApps() {
  return (
    <div>
      <div className="store-links">
        <a href={ANDROID_APP_URL} className="store-badge">
          {/* A plain <img>: Google's file as it is, already small (5 KB). */}
          <img src="/brand/google-play-badge.png" alt="Get it on Google Play" width={646} height={250} />
        </a>
        <a href={IPHONE_APP_URL} className="store-link">
          <PhoneIcon size={22} />
          <span><small>iPhone app on</small> <b>TestFlight</b></span>
        </a>
      </div>
      <p className="text-xs leading-relaxed text-muted">On iPhone, Apple asks you to get its TestFlight app first.</p>
    </div>
  )
}
