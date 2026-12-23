import type { Metadata } from 'next'
import Link from 'next/link'
import { PolicyPage } from '@/app/ui/policy-page'

export const metadata: Metadata = { title: 'Licence' }

export default function LicencePage() {
  return (
    <PolicyPage
      eyebrow="Open source"
      title="Licence"
      summary="HeyNaija’s code is free software under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later). This page explains what that means, and what it does not cover."
      updated="23 December 2026"
      sections={[
        {
          id: 'code',
          title: 'The code',
          body: (
            <>
              <p>Under the AGPL, anyone may use, study, change and share HeyNaija’s code. In return:</p>
              <ul>
                <li>Anyone who shares it, changed or not, must share it under the same licence.</li>
                <li>
                  Anyone who runs a changed version as a service for others must offer those users the
                  source code of their version. This is what keeps a closed copy of HeyNaija from being run
                  without giving its changes back.
                </li>
              </ul>
              <p>
                The full licence text is in the <code>LICENSE</code> file with the code, and at{' '}
                <a href="https://www.gnu.org/licenses/agpl-3.0.html">gnu.org/licenses/agpl-3.0.html</a>.
              </p>
            </>
          ),
        },
        {
          id: 'source',
          title: 'Where the source is',
          body: (
            <p>
              The source code is public at{' '}
              <a href="https://github.com/HeyNaija/heynaija">github.com/HeyNaija/heynaija</a>. HeyNaija runs
              the code on its <code>main</code> branch, and changes are proposed there as pull requests.
            </p>
          ),
        },
        {
          id: 'third-party',
          title: 'Code by others',
          body: (
            <>
              <p>HeyNaija is built with free software written by others. Two parts it includes carry licences of their own:</p>
              <ul>
                <li>
                  <strong>chessground</strong>, the chess board on game pages, and <strong>chessops</strong>, which works
                  out legal moves. Both are by the Lichess developers and licensed under the GNU General Public License,
                  version 3 or later (GPL-3.0-or-later), which can be combined with the AGPL. Their source is at{' '}
                  <a href="https://github.com/lichess-org/chessground">github.com/lichess-org/chessground</a> and{' '}
                  <a href="https://github.com/niklasf/chessops">github.com/niklasf/chessops</a>.
                </li>
              </ul>
            </>
          ),
        },
        {
          id: 'schools',
          title: 'The list of schools',
          body: (
            <>
              <p>
                Most of the nursery, primary and secondary schools in Find your set come from{' '}
                <a href="https://data.humdata.org/dataset/nigeria-education-facilities">Nigeria – Schools</a> by GRID3
                (eHealth Africa and Proxy Logics, 2020), under the{' '}
                <a href="https://creativecommons.org/licenses/by/4.0/">Creative Commons Attribution 4.0 licence</a>. Anyone
                may use that list, if they say where it came from.
              </p>
              <p>
                We changed it. We put some names and places right, and left out schools that were listed twice or had no name
                of their own. Members add to the list and correct it. GRID3 has not checked our changes.
              </p>
            </>
          ),
        },
        {
          id: 'not-covered',
          title: 'What the licence does not cover',
          body: (
            <ul>
              <li>
                <strong>What members post.</strong> Your posts and images are yours, not covered by the code
                licence. Posts are public; see the <Link href="/privacy">privacy policy</Link>.
              </li>
              <li>
                <strong>The HeyNaija name and wordmark.</strong> A copy of the code is welcome, but it should
                not be presented as HeyNaija.
              </li>
            </ul>
          ),
        },
      ]}
    />
  )
}
