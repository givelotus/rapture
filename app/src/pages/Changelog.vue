<template>
  <div class="column no-wrap full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="arrow_back"
          :aria-label="$t('setup.back')"
          data-testid="changelog-back-btn"
          @click="handleBack"
        />
        <div class="ui-toolbar__title col ellipsis text-h6 q-ml-sm">
          {{ $t('SettingPanel.changeLog') }}
        </div>
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col column no-wrap overflow-hidden">
      <UiPage
        class="col full-height overflow-hidden relative-position"
        :style-fn="pageStyle"
      >
        <UiScrollArea
          class="changelog-scroll q-px-sm absolute-full"
          data-scroll-key="changelog"
        >
          <div class="text-h6">v0.4.6 — 2026-12-30</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Seamless Multi-Tab &amp; Multi-Window Use</strong>: Keep
                Rapture open in multiple browser tabs or windows at the same
                time without locking each other out — balances, chats, and
                activity stay in sync and switch over smoothly if you close your
                main tab.
              </li>
              <li>
                <strong>Pin Favorite Conversations</strong>: Pin and unpin
                conversations right from your chat sidebar so your most
                important chats always stay at the top of the list.
              </li>
              <li>
                <strong>Lotus (XPI) Group Chats</strong>: Group chats now work
                seamlessly with Lotus (XPI) payments alongside your direct
                messages.
              </li>
              <li>
                <strong>Call Ringtones &amp; Clearer Call Feedback</strong>:
                Incoming and outgoing voice/video calls now play an audible
                ringtone, connect more reliably across restrictive networks, and
                show clear error messages if a call cannot connect.
              </li>
              <li>
                <strong>Cleaner Game Cards &amp; Flexible Stakes</strong>:
                In-chat game cards are faster and cleaner to read, with updated
                Lotus stake options and no artificial stake caps.
              </li>
              <li>
                <strong>Smoother Sign-In &amp; Message Retries</strong>: Passkey
                sign-in works reliably across more password managers and
                browsers, notifications stay clickable above dialogs, and failed
                messages recover and retry cleanly with a single click.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.5 — 2026-12-29</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Streamlined Account Restore</strong>: Switch cleanly
                between <strong>Username / Password</strong>,
                <strong>Passkey</strong>, and
                <strong>Recovery Codes</strong> tabs when restoring an account,
                with browser and password-manager autofill support and a network
                switcher right on the Restore screen.
              </li>
              <li>
                <strong>Clearer Invites &amp; Account Activation</strong>:
                Invalid or expired invite and claim links now show clear
                feedback, and new accounts get friendlier step-by-step
                activation guidance.
              </li>
              <li>
                <strong>Layout &amp; Mobile Ergonomics Polish</strong>: Refined
                spacing, button alignment, and mobile touch ergonomics across
                Setup, Identity Switcher, Contacts, Wallet, and Settings.
              </li>
              <li>
                <strong>Localized Message Fix</strong>: Fixed special
                <code>@</code> characters in translated restore messages so
                prompts display properly in every language.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.4 — 2026-12-29</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Multiple Browser Windows &amp; Tabs</strong>: Open
                Rapture in multiple tabs or windows without re-entering your
                password or locking the other tab — your unlocked session stays
                in memory and locking one tab locks them all.
              </li>
              <li>
                <strong>Smarter Multi-Device Coordination</strong>: Open games,
                automatic swaps, and alerts now coordinate across your phone,
                desktop, and browser tabs so only one device auto-responds and
                background devices stay quiet while you're active on another
                screen.
              </li>
              <li>
                <strong
                  >Encrypted Cloud Backup (Passkey &amp; @handle
                  Password)</strong
                >: Back up your account to your relay using a Passkey (no
                username needed) or your @handle and password, change your
                backup password anytime without losing Passkey access, check
                password strength with the new strength meter, and restore on a
                new device right from setup.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.3 — 2026-12-28</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Lotus Identity Addresses</strong>: Show and share Lotus
                identity addresses in your QR code and invites, add contacts
                directly by Lotus address, and keep older contact addresses
                working seamlessly.
              </li>
              <li>
                <strong
                  >Account Registration &amp; Paired-Contact Messaging</strong
                >: Introduce a 10 XPI registration fee with instant invite-link
                activation and paired-contact free messaging, plus faster claim
                sweeps for newly funded invites.
              </li>
              <li>
                <strong>Setup Network Switcher</strong>: Use the Mainnet and
                Testnet switcher during setup to pick live Mainnet or Testnet
                before creating or restoring an identity.
              </li>
              <li>
                <strong>Wallet Protection &amp; Privacy Hardening</strong>: Add
                Password or Passkey wallet protection with 15-minute auto-lock,
                30-second clipboard auto-clear for backup codes, and OS Keychain
                support on desktop, along with stronger browser security
                protections.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.2 — 2026-12-25</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Invite Links &amp; QR Auto-Join</strong>: Share
                scannable QR codes for funded invite links, scan or paste invite
                links in the app to jump straight into onboarding, match live
                Mainnet or Testnet automatically, and send an automatic intro
                message so you and your contact connect right away.
              </li>
              <li>
                <strong>Pending Invites &amp; Reclaim Funds</strong>: Save
                funded invite links per identity and network so you can re-copy
                the link, show its QR code, or reclaim unclaimed funds back to
                your wallet anytime.
              </li>
              <li>
                <strong>Sidebar &amp; Backup Polish</strong>: Refresh the
                sidebar balance into a sleek one-line floating frosted-glass
                pill, tidy up spacing on the backup verification screen, and
                hide the Wallet backup reminder automatically once your backup
                codes are verified.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.1 — 2026-12-24</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Shared Wallet Balances Across Identities</strong>: Share
                your wallet balance for each network across all of your
                identities, including Lotus message stamps and private payments
                sent or received on any identity.
              </li>
              <li>
                <strong>Per-Identity Network Switching</strong>: Switch each
                identity between live Mainnet and Testnet independently, with
                separate local storage for each network.
              </li>
              <li>
                <strong>Automatic Identity Recovery &amp; Device Sync</strong>:
                Automatically rediscover your previously used identities when
                restoring from your recovery backup, and keep your identity list
                in sync when pairing another device.
              </li>
              <li>
                <strong>Background Unread Alerts &amp; App Icon Badges</strong>:
                Check for new messages across your other identities in the
                background, show unread badges in the app and on your Dock or
                taskbar icon, and deliver privacy-preserving desktop
                notifications without revealing message contents.
              </li>
              <li>
                <strong>Interface &amp; Layout Polish</strong>: Refresh light
                and dark panel headers, unify the rounded message composer,
                reveal message actions on hover, sharpen horizontal tab
                underlines, and align active indicators across the navigation
                rail and sidebar lists.
              </li>
              <li>
                <strong>Mobile Settings &amp; Contacts Cleanups</strong>: Show
                all Settings options directly on narrow screens and tidy up
                mobile Settings and Contacts headers and layout.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.4.0 — 2026-12-21</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Lotus Testnet Messaging &amp; Stamp Wallet</strong>:
                Send and receive encrypted messages, forum posts, and payments
                on Lotus Testnet (<code>tXPI</code>), with incoming pending
                balances shown right away while transactions confirm.
              </li>
              <li>
                <strong>1 tXPI Default Message Stamp</strong>: Set the default
                Lotus message stamp to <code>1 tXPI</code>, verify your balance
                and network fee before queuing a message, and keep failed
                messages in chronological order so you can retry cleanly.
              </li>
              <li>
                <strong>Rapture Faucet, Receive &amp; Bot Updates</strong>:
                Route Receive screens, identity QR codes, and the Rapture Faucet
                through your active stamp network, with smoother group invites
                and more reliable bot messaging.
              </li>
              <li>
                <strong>Multi-Device Sync &amp; Pairing Polish</strong>: Share
                pairing sessions reliably across servers, hide browser-extension
                PIN sync when unavailable on the current browser or app, and
                remove redundant verification prompts during device pairing.
              </li>
              <li>
                <strong>Interface, Layout &amp; Accessibility Polish</strong>:
                Unify Settings navigation, refine chat header and composer
                spacing, improve mobile tap targets and screen layout, and
                replace technical wording with clear plain-English labels.
              </li>
              <li>
                <strong>Security &amp; Dependency Updates</strong>: Upgrade core
                libraries and clear security advisories across the web app and
                wallet packages.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.3.0 — 2026-10-12</div>
          <div class="text-body1">
            <ul>
              <li>
                <strong>Multi-Chain Unified Wallet &amp; Nakamoto SPV</strong>:
                Support Monad (<code>MON</code>), Ethereum (<code>ETH</code>),
                Solana (<code>SOL</code>), eCash (<code>XEC</code>), Bitcoin
                (<code>BTC</code>), Bitcoin Cash (<code>BCH</code>), Lotus
                (<code>XPI</code>), Dogecoin (<code>DOGE</code>), Litecoin
                (<code>LTC</code>), and Tempo (<code>TEMPO</code>) under a
                unified <code>ChainAdapter</code> architecture with
                capability-driven Nakamoto SPV descriptors.
              </li>
              <li>
                <strong>Direct Messages, Forum &amp; Stealth Stamps</strong>:
                Send encrypted direct messages, topic posts, and votes with
                recipient-controlled stealth stamp payments and relay
                verification across accepted payment networks.
              </li>
              <li>
                <strong
                  >Email Bridge, OpenPGP WKD &amp; RFC 5322 Threading</strong
                >: Bridge conversations to and from standard email with
                deterministic <code>Message-ID</code> /
                <code>In-Reply-To</code> / <code>References</code> threading,
                OpenPGP Web Key Directory
                (<code>/.well-known/openpgpkey</code>), single-record domain
                discovery (<code>/.well-known/cashweb.json</code>), automatic
                outbound reply allowances, and self-custodial
                <code>/onboard</code> claim links.
              </li>
              <li>
                <strong
                  >Attention Screener, Reply-Once &amp; Full-Text Search</strong
                >: Screen first-time senders with AVU stamp floors, grant
                single-reply allowances, and search across messages and contacts
                instantly.
              </li>
              <li>
                <strong>Actionable Calendar Invites &amp; vCard Contacts</strong
                >: Send, preview, and respond to structured calendar invitations
                and contact cards directly in chat.
              </li>
              <li>
                <strong
                  >Join-Semilattice Journal &amp; Self-Encrypted Outbox</strong
                >: Synchronize sent messages, read watermarks, conversation
                subjects, and message tombstones across devices using a
                commutative, associative, idempotent join-semilattice state
                engine.
              </li>
              <li>
                <strong>Cold-Vault Auto-Sweeper</strong>: Automatically sweep
                accumulated stamp balances above a configurable threshold to a
                designated cold-storage address.
              </li>
              <li>
                <strong>Blind WebPush Notifications</strong>: Receive
                content-free RFC 8030 / RFC 8292 VAPID wakeup notifications
                filtered by AVU stamp thresholds and blinded contact wakeup
                tokens.
              </li>
              <li>
                <strong>Mera Passkey Sign-In &amp; Identity Recovery</strong>:
                Sign in with WebAuthn passkeys, split recovery shares, and
                restore historical BIP39 identities with profile preview before
                activation.
              </li>
              <li>
                <strong>AVU Energy Oracle (<code>1 AVU = 1 kWh</code>)</strong>:
                Value balances and default message stamps against global
                electrical energy (<code>GET /oracle/v1/feed</code>) with
                multi-timeframe price and parity charts.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.23 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Convert everything from vuex to pinia</li>
              <li>Convert most of the codebase to typescript</li>
              <li>Fix various bugs associated with pinia upgrade</li>
              <li>Retheme the form entirely</li>
              <li>Remove nested QLayouts to fix rendering issues on mobile</li>
              <li>Upgrade quasar to the latest version</li>
              <li>
                Fixed keyboard/input box rendering issues on mobile Safari
              </li>
              <li>
                Fixed issue where in some cases clicking a contact was
                unresponsive.
              </li>
              <li>
                Update Workbox options to set that the PWA should auto update.
                🤞
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.22 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Add spinner at forum page before posts are loaded (#499)</li>
              <li>Custom window bar for electron build. (#496)</li>
              <li>Forum: add link icon to post titles containing URL (#498)</li>
              <li>Give topic hints to user when posting (#497)</li>
              <li>Enable configuration for a "compact mode" (#495)</li>
              <li>Use percent instead of vw for post size (#494)</li>
              <li>Fix width on small devices (#493)</li>
              <li>Fix margin in reply view (#492)</li>
              <li>Add <code>top</code> sort to Forum (#491)</li>
              <li>Fix Threshold filtering on Forum (#490)</li>
              <li>Add some configurability to the Forum feed (#489)</li>
              <li>(sorts) Update POST UX (#487)</li>
              <li>Change header color to white (#488)</li>
              <li>Remove mentions of minimum acceptance price (#486)</li>
              <li>Add error notification to Create Post screen (#485)</li>
              <li>Remove forum icon from title bar in Forum screen (#484)</li>
              <li>Add toast on post, and ensure it loads (#483)</li>
              <li>Fix topic filtering button on Forum (#482)</li>
              <li>
                Protect <code>/forum/new-post</code> route for non-signed up
                users (#481)
              </li>
              <li>Open links in new browser tab (#480)</li>
              <li>Add message markdown preview (#479)</li>
              <li>Fix Reply, Send File, and Give Lotus Actions (#477)</li>
              <li>Fix scrolling behavior in chat on new messages (#476)</li>
              <li>Update butons on Forum title bar (#475)</li>
              <li>Remove CircleCI builds (#474)</li>
              <li>Move header buttons to side panel of Forum (#473)</li>
              <li>Invert ChatLayout to be above the actual Chat page (#472)</li>
              <li>Change formatting of timestamps in forum (#467)</li>
              <li>Update Android manifests for Google Play (#468)</li>
              <li>Fix type warning on <code>errorNotify</code></li>
              <li>
                Upgrade quasar and capacitor to latest version within channel
              </li>
              <li>Fix reply attachment to parent messages (#466)</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.21 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Add a Forum feature so people can post, reply, and vote on
                topics
              </li>
              <li>Fix P2PKH sends to non-Stamp wallets.</li>
              <li>Fix the ability to delete single messages.</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.20 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Fixes signup issue when attempting to create an account.</li>
              <li>
                Convert more code to typescript and fix misc associated issues.
              </li>
              <li>Paralellize message downloading and deletion.</li>
              <li>Fix remote wallet wipe functionality.</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.19 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Check all UTXOs before sending messages as a precautionary
                measure to avoid losing coins.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.18 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Added support for adding a contact via links to
                https://web.stampchat.io/#/chat/&lt;address&gt; This can be used
                to on-board new users directly though a link.
              </li>
              <li>Fix Stamp Android packaging to properly say "Stamp"</li>
              <li>
                Fix an issue with change generation under certain cases omitting
                a change output and creating a very high fee transaction.
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.17 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Make references to sending Lotus to be more thematic</li>
              <li>Redenominate the UI to Lotus everywhere with 2 decimals</li>
              <li>Updating your avatar now works correctly</li>
              <li>
                Reply components now show contents of the messages they replied
                to (Except for in group chat)
              </li>
              <li>
                Clip long words in userlist captions to prevent widget overflows
              </li>
              <li>More fixes to restoring state on schema version change</li>
              <li>Fix display of addresses in the Transactions Dialog</li>
              <li>Fix seed phrase entry to allow spaces</li>
              <li>One (final?) fix to the scrolling behavior</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.16 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Fix bug with stamp amounts not being settable after upgrading to
                Quasar 2
              </li>
              <li>Fix more issues with scrolling on Quasar 2</li>
              <li>Clean up Ok/Cancel button placements</li>
              <li>Fix storage migrations when schema changes</li>
              <li>
                Move setup dialog to after main layout loads so homepage can be
                seen
              </li>
              <li>Add confirmation route for remote wiping wallet</li>
              <li>
                Added a link to the lotus lounge faucet from the deposit screen
              </li>
              <li>
                Clicking anywhere on the contact "notivations" button now
                toggles it
              </li>
              <li>Remove several non-functioning widgets in the UI</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.15 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Fix scrolling behavior on Quasar 2</li>
              <li>Fix attaching images to messages</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.14 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Upgrade to quasar v2, vuejs v3, and vuex v4</li>
              <li>Convert wallet and messaging libraries to typescript</li>
              <li>Rewrite vuex local storage module</li>
              <li>
                Fix a significant number of bugs which were revealed during
                typescript conversion
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.13 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Fix issue where received stamps and stealth amounts were adding
                invalid utxos to wallet due to using the transactionss TxHash
                instead of TxId
              </li>
              <li>
                Fix sending Lotus to legacy wallets via P2PKH transactions
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.12 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Use XAddresses</li>
              <li>Use <code>Lotus</code> and <code>XPI</code> units</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.11 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Change licensing to be GPL for UI, and MIT for libraries</li>
              <li>Fix balance button on UI</li>
              <li>
                Various improcements to transaction construction and change
                creation
              </li>
              <li>Update quasar and other dependencies</li>
            </ul>
          </div>

          <div class="text-h6">v0.0.10 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Ensure UTXOs are unable to be used twice during transaction
                construction
              </li>
              <li>
                Select UTXOs and fee rates to avoid creating change almost
                always
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.9 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>
                Fix various issues with transaction construction which were
                causing coin burns
              </li>
            </ul>
          </div>

          <div class="text-h6">v0.0.8 Changelog</div>
          <div class="text-body1">
            <ul>
              <li>Use Stamp icon on EULA screen</li>
              <li>Add stamp icon to assets and use it for default news icon</li>
              <li>Fix copy on news page to say Stamp</li>
              <li>Add HostFat to default contacts</li>
              <li>Update EULA copy</li>
              <li>Remove add/remove UTXO log lines which slow down client</li>
              <li>
                Remove the need to recalculate wallet balance from all UTXOs
              </li>
              <li>Increase chunk size when reloading messages</li>
              <li>
                Implement a quick-and-dirty way to reset your remote wallet
              </li>
              <li>Fix bugs in forwardUTXOsToAddress when deleting messages</li>
              <li>Add recording of p2pkh transactions in remote outbox</li>
              <li>
                Refresh contacts on start, including fetching profile image
              </li>
            </ul>
          </div>
        </UiScrollArea>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { useRouter } from 'vue-router'

import { viewportPageStyle } from 'src/utils/layout'
import { goBack } from 'src/utils/navigation'
import {
  UiButton,
  UiHeader,
  UiPage,
  UiPageContainer,
  UiScrollArea,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'

export default defineComponent({
  props: {},
  components: {
    UiButton,
    UiHeader,
    UiPage,
    UiPageContainer,
    UiScrollArea,
    UiToolbar,
  },
  setup() {
    const router = useRouter()
    return {
      pageStyle: viewportPageStyle as UiPageStyleFn,
      handleBack() {
        goBack(router, '/settings')
      },
    }
  },
})
</script>

<style lang="scss" scoped>
.changelog-scroll code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
  padding: 0.1em 0.35em;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.14);
}

.reply {
  padding: 5px 0;
  color: var(--q-color-text);
  background: var(--q-color-background);
  padding-left: 8px;
  border-left: 3px;
  border-left-style: solid;
  border-left-color: var(--q-primary);
}

.scroll-area-bordered {
  border-right: 1px;
  border-right-style: solid;
  border-right-color: var(--q-separator-color, rgba(0, 0, 0, 0.12));
  border-bottom: 1px;
  border-bottom-style: solid;
  border-bottom-color: var(--q-separator-color, rgba(0, 0, 0, 0.12));
}
</style>
