import type { Metadata } from 'next'
import { sitePicturePreview } from '@/lib/previews-server'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { type ReactNode, Suspense } from 'react'
import { ContactEmail, PolicyPage } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getGuides } from '@/lib/api'

const pageMetadata = {
  title: '2027 general elections: a guide',
  description:
    'The two election days in January and February 2027, how to collect your PVC, how to vote, and how results reach INEC’s results portal. Every fact links to INEC or another named source.',
} satisfies Metadata

export async function generateMetadata(): Promise<Metadata> {
  const { title, description } = pageMetadata
  return { ...pageMetadata, ...(await sitePicturePreview('election', { title, description, url: '/election' })) }
}

/** The day every fact and link on this page was last checked against its source. Change it only after doing that. */
const CHECKED = '29 November 2026'

/** The day the PVC collection dates were last checked. The rest of the page was not checked again then. */
const PVC_CHECKED = '1 January 2027'

const INEC = {
  calendar: 'https://www.inecnigeria.org/elections/calendar',
  voterGuide: 'https://www.inecnigeria.org/voters/education',
  parties: 'https://www.inecnigeria.org/parties',
  portal: 'https://cvr.inecnigeria.org/',
  pvc: 'https://cvr.inecnigeria.org/pvc',
  pvcExtension: 'https://www.inecnigeria.org/press/extension-of-the-period-for-the-collection-of-permanent-voters-card-pvc',
  voterStatus: 'https://cvr.inecnigeria.org/vvs',
  pollingUnits: 'https://cvr.inecnigeria.org/pu',
  irev: 'https://inecelectionresults.ng/',
  site: 'https://www.inecnigeria.org/',
}
/** Daily Trust's report of the same INEC statement, which says more than the page on INEC's site. */
const PVC_NEWS = 'https://dailytrust.com/breaking-inec-extends-pvc-collection-deadline-to-january-7/'
const ACT = 'https://placng.org/i/wp-content/uploads/2026/03/ElectoralAct2026.pdf'

/** A link that leaves HeyNaija. */
function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/**
 * The 2027 election guide (flag electionGuide). Keke answers from this page
 * (apps/api/src/keke/knowledge.ts), so every sentence here must be one we can
 * stand behind: a fact from INEC, the Electoral Act 2026 or a named outlet, with
 * its link beside it. No candidates, no parties' positions, no predictions and no
 * results: the page links to INEC for those. When a fact changes, change the page
 * and CHECKED together.
 */
export default function ElectionGuidePage() {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Guide />
    </Suspense>
  )
}

async function Guide() {
  if (!(await getGuides()).election) notFound()

  return (
    <PolicyPage
      eyebrow="Nigeria guide"
      title="2027 general elections: a guide"
      summary="The two election days, how to collect your PVC, how to vote, and how results reach INEC’s results portal. Every fact here comes from INEC, the Electoral Act 2026 or a named news outlet, and links to it. HeyNaija supports no party and no candidate."
      updated={CHECKED}
      updatedLabel="Checked on"
      draft={false}
      notice={
        <p className="notice" role="note">
          INEC runs the elections, not HeyNaija. INEC has changed the election dates once already. If this page and INEC
          disagree, INEC is right. Tell us and we will correct the page.
        </p>
      }
      footer={
        <p>
          Ask in any post: write @keke and your question. <Link href="/about/keke">How Keke answers</Link>
        </p>
      }
      sections={[
        {
          id: 'dates',
          title: 'The two election days',
          body: (
            <>
              <ul>
                <li>
                  <strong>Saturday 16 January 2027:</strong> the election of the President and the National Assembly. The
                  National Assembly is the Senate and the House of Representatives. This election is held in all 36
                  states and the Federal Capital Territory.
                </li>
                <li>
                  <strong>Saturday 6 February 2027:</strong> the election of state governors and the State Houses of
                  Assembly.
                </li>
              </ul>
              <p>
                Both dates are on <Out href={INEC.calendar}>INEC’s election calendar</Out>.
              </p>
              <p>
                Not every state elects a governor on 6 February. News outlets report that eight states choose their
                governor in a different year: Anambra, Bayelsa, Edo, Ekiti, Imo, Kogi, Ondo and Osun (
                <Out href="https://www.legit.ng/nigeria/1682247-list-states-governorship-elections-hold-2027-why">Legit.ng</Out>
                ). The Federal Capital Territory has no governor.
              </p>
              <p>
                INEC first set the two votes for 20 February and 6 March 2027. It moved both after the Electoral Act 2026
                became law (
                <Out href="https://von.gov.ng/inec-issues-revised-timetable-for-2027-general-election/">Voice of Nigeria</Out>
                ).
              </p>
            </>
          ),
        },
        {
          id: 'campaigns',
          title: 'When campaigning stops',
          body: (
            <>
              <p>
                The Electoral Act 2026 says public campaigning ends 24 hours before polling day (section 98). INEC’s
                timetable gives the last campaign days:
              </p>
              <ul>
                <li>
                  <strong>Thursday 14 January 2027</strong> for the presidential and National Assembly elections.
                </li>
                <li>
                  <strong>Thursday 4 February 2027</strong> for the governorship and State Assembly elections.
                </li>
              </ul>
              <p>
                The timetable was reported by{' '}
                <Out href="https://www.tvcnews.tv/inec-announces-campaign-timetable-for-2027-general-elections/">TVC News</Out>.
              </p>
              <p>
                The Act also makes it an offence to broadcast, publish, advertise or circulate material that promotes or
                opposes a party or a candidate in the 24 hours before polling day, or on polling day (section 100). You can
                read{' '}
                <Out href={ACT}>the Electoral Act 2026</Out> in the copy kept by the Policy and Legal Advocacy Centre.
              </p>
            </>
          ),
        },
        {
          id: 'pvc',
          title: 'Your PVC',
          body: (
            <>
              <p>
                A PVC is a Permanent Voter Card. INEC’s rule is “No PVC, no voting”. You must bring your own card to your
                polling unit. INEC says a temporary voter card is not accepted (
                <Out href={INEC.voterGuide}>INEC’s voter guide</Out>).
              </p>
              <ul>
                <li>
                  <strong>Registration has ended.</strong> INEC’s voter portal says the Continuous Voter Registration
                  exercise has ended. You cannot register now for these elections.
                </li>
                <li>
                  <strong>Collection has started.</strong> INEC’s chairman said PVC collection would start on 9 October
                  2026, at collection centres in each Local Government Area (
                  <Out href="https://www.premiumtimesng.com/news/top-news/914671-2027-inec-sets-date-for-pvc-collection.html">
                    Premium Times
                  </Out>
                  ).
                </li>
                <li>
                  <strong>The last day to collect is Thursday 7 January 2027.</strong> INEC moved it from 31 December 2026 (
                  <Out href={INEC.pvcExtension}>INEC’s press release</Out>). Go to INEC’s office in your Local Government
                  Area. In the Federal Capital Territory, go to your Area Council office. Cards are not given out on
                  public holidays (<Out href={PVC_NEWS}>Daily Trust</Out>).
                </li>
                <li>
                  <strong>Some voters can download their PVC until Friday 15 January 2027.</strong> This is for people who
                  moved their registration, or who asked INEC in time for a replacement card. Choose Get Downloadable PVC on{' '}
                  <Out href={INEC.portal}>INEC’s voter portal</Out>. If you registered for the first time, you cannot
                  download yours. Collect the card by 7 January (<Out href={PVC_NEWS}>Daily Trust</Out>).
                </li>
                <li>
                  <strong>If you have missed the last day, ask INEC.</strong> Its phone number and email address are below.
                </li>
              </ul>
              <h3>To find where your card is</h3>
              <ol>
                <li>
                  Open <Out href={INEC.pvc}>PVC Pickup on INEC’s voter portal</Out>. The portal asks you to sign in or
                  create an account with INEC.
                </li>
                <li>Follow INEC’s steps to see your card’s status and your collection centre.</li>
              </ol>
              <h3>To check that you are on the register</h3>
              <p>
                Open <Out href={INEC.voterStatus}>Check Voter Status on INEC’s voter portal</Out> and enter your details.
              </p>
              <h3>If you have a question about your card</h3>
              <p>
                Ask INEC. Its voter portal gives this phone number and email address: 0700-2255-4632 and iccc@inec.gov.ng.
                HeyNaija cannot see the voter register and cannot check a card for you.
              </p>
            </>
          ),
        },
        {
          id: 'polling-unit',
          title: 'Your polling unit',
          body: (
            <>
              <p>
                You vote at the polling unit where you are registered. To find it, open{' '}
                <Out href={INEC.pollingUnits}>INEC’s Polling Unit Locator</Out> and choose your state, your Local
                Government Area, your ward and your unit.
              </p>
              <p>
                HeyNaija does not list polling units or their addresses. Only INEC’s list is right. If someone tells you
                that your polling unit has moved, check it with INEC before you believe it or share it.
              </p>
            </>
          ),
        },
        {
          id: 'voting',
          title: 'On polling day',
          body: (
            <>
              <p>
                These steps are from <Out href={INEC.voterGuide}>INEC’s voter guide</Out>. Check it again close to the day,
                in case INEC changes a time or a step.
              </p>
              <ul>
                <li>
                  <strong>Hours:</strong> polling units open at 8:30 in the morning. Accreditation and voting run together
                  until 2:30 in the afternoon. INEC says every voter in the queue by 2:30 is entitled to vote.
                </li>
              </ul>
              <ol>
                <li>Join the queue at your polling unit, with your PVC.</li>
                <li>Give your PVC to the polling official. The official reads the card with a device called the BVAS.</li>
                <li>
                  The BVAS checks your fingerprint. If the fingerprint does not work, it checks your face.
                </li>
                <li>An official finds your name on the register, then signs, stamps and gives you your ballot paper.</li>
                <li>Go to the voting cubicle. Put your thumbprint in the box beside the party you choose.</li>
                <li>Fold the ballot paper and put it in the ballot box.</li>
              </ol>
              <p>
                BVAS means Bimodal Voter Accreditation System. After voting, INEC says you may leave, or stay at least
                300 metres away to watch the count.
              </p>
              <h3>What the law forbids at a polling unit</h3>
              <ul>
                <li>
                  <strong>Your vote is secret.</strong> INEC says nobody may see your choice, including party agents and
                  security officers.
                </li>
                <li>
                  <strong>No campaigning.</strong> Within 300 metres of a polling unit on election day, the Electoral Act
                  2026 forbids asking for votes, shouting slogans, and wearing or showing a party symbol, photograph or
                  card (section 130).
                </li>
                <li>
                  <strong>No buying or selling of votes.</strong> INEC lists it among the election offences, for the
                  person who pays and the person who accepts.
                </li>
              </ul>
            </>
          ),
        },
        {
          id: 'results',
          title: 'How results reach INEC’s results portal',
          body: (
            <>
              <p>
                INEC’s results portal is called IReV, the INEC Result Viewing Portal. It is at{' '}
                <Out href={INEC.irev}>inecelectionresults.ng</Out>. This is how a result gets there, in INEC’s own
                account (<Out href={INEC.voterGuide}>INEC’s voter guide</Out>):
              </p>
              <ol>
                <li>When voting ends, the presiding officer counts the ballots in the open, at the polling unit.</li>
                <li>
                  The presiding officer writes the result on a form called Form EC8A, and pastes a copy up at the polling
                  unit.
                </li>
                <li>The presiding officer sends a picture of the signed form to IReV.</li>
                <li>
                  The results are then added up, level by level. INEC calls this collation. It goes from the polling
                  units to the ward, then to the Local Government Area, then upwards to the level of the office being
                  filled.
                </li>
                <li>A returning officer declares the result for each office.</li>
              </ol>
              <h3>What IReV shows, and what it does not</h3>
              <ul>
                <li>IReV shows pictures of the result forms from polling units. You can look up your own unit.</li>
                <li>IReV does not add the forms up, and it does not name a winner.</li>
                <li>
                  If a form cannot be sent because the network fails, the Electoral Act 2026 says the paper Form EC8A
                  remains the main record for collation (section 60).
                </li>
              </ul>
              <h3>What it takes to win</h3>
              <ul>
                <li>
                  <strong>President:</strong> the highest number of votes in the country, and at least a quarter of the
                  votes in at least two-thirds of the 36 states and the Federal Capital Territory. INEC puts that at 24
                  of them.
                </li>
                <li>
                  <strong>Governor:</strong> the highest number of votes in the state, and at least a quarter of the votes
                  in two-thirds of the state’s Local Government Areas.
                </li>
                <li>
                  <strong>National Assembly and State Assembly:</strong> the most valid votes in the constituency.
                </li>
              </ul>
              <p>
                INEC has given no date for declaring the results. A result is official only when INEC’s returning officer
                declares it. Treat every figure you see before then as unconfirmed, wherever you see it. HeyNaija does not
                count votes and will not name a winner before INEC does.
              </p>
            </>
          ),
        },
        {
          id: 'checking',
          title: 'Check a claim before you share it',
          body: (
            <>
              <p>
                False claims spread fastest in the days around a vote. Common ones are that a candidate has withdrawn,
                that a date or a polling unit has changed, or that a result is final before INEC has declared it.
              </p>
              <p>For anything about how the election is run, check INEC first:</p>
              <ul>
                <li>
                  <Out href={INEC.site}>INEC’s website</Out>, and INEC’s accounts named on it.
                </li>
                <li>
                  <Out href={INEC.parties}>INEC’s list of registered political parties</Out>. For candidates, use INEC’s
                  own lists. HeyNaija does not publish a list of candidates.
                </li>
              </ul>
              <p>These independent groups check claims and publish what they find:</p>
              <ul>
                <li>
                  <Out href="https://dubawa.org/">Dubawa</Out>
                </li>
                <li>
                  <Out href="https://africacheck.org/">Africa Check</Out>
                </li>
                <li>
                  <Out href="https://factcheckhub.com/">FactCheckHub</Out>
                </li>
                <li>
                  <Out href="https://yiaga.org/">Yiaga Africa</Out>, which observes elections.
                </li>
              </ul>
              <p>
                HeyNaija has no arrangement with any of them. On HeyNaija, you can report a post that gives false
                information about voting: choose <strong>False election information</strong>. Rule 7 of{' '}
                <Link href="/rules#rules">the rules</Link> says what is not allowed around elections.
              </p>
            </>
          ),
        },
        {
          id: 'about-this-page',
          title: 'About this page',
          body: (
            <>
              <ul>
                <li>Every fact and link on this page was checked against its source on {CHECKED}.</li>
                <li>The dates for collecting a PVC were checked again on {PVC_CHECKED}.</li>
                <li>
                  The page has no candidates, no opinions, no predictions and no results. HeyNaija supports no party and
                  no candidate.
                </li>
                <li>
                  <Link href="/about/keke">Keke</Link> answers election questions from this page only. Where Keke and this
                  page disagree, this page is right. Where this page and INEC disagree, INEC is right.
                </li>
                <li>
                  If something here is wrong or out of date, write to <ContactEmail /> or post it on the{' '}
                  <Link href="/ideas">ideas board</Link>.
                </li>
              </ul>
            </>
          ),
        },
      ]}
    />
  )
}
