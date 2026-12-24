# RoundClose read-only participant entry

Run `node app/native-public-participant-preview.cjs` on the local development computer. It serves a signed-out visitor view on loopback only. This is a separate entry from the private organizer desk, not a deployment.

A visitor can **Try a Testnet rehearsal** or **Open a shared round**. The rehearsal is clearly labeled and uses the same native Testnet participant reader as an ordinary shared grant round. The visitor does not need a login, invite, identity credential, wallet extension or terminal. Opening either link does not trigger a read until the visitor presses **Check Testnet round and address**. An ordinary link never fills anyone's public address. The shared round stays selected after an unavailable read, so the visitor can try again without opening the link again. The link is navigation data only. The backend verifies the exact deployment and funding receipts and current ledger/assignment before showing any whole-round amounts. An unassigned address is not proof of wallet ownership or authorization to act.

The optional paste form validates the round-reference format and copies its fragment within this browser document. It never opens the provided URL, accepts no URL with query data or credentials, and only accepts this entry's origin or a local 127.0.0.1 organizer link with the exact participant route. No input is included in the link, a request URL, server logs, cookies, or a result cache. Evidence references are public. Public addresses are processed in the POST body only and displayed back only on a verified result. The existing private organizer and standalone Varial local desks are unchanged.

The separate preview serves only a landing redirect, the participant GET/POST, and the exact style/script assets. It does not mount organizer recovery, wallet, signed write, or arbitrary RPC forwarding routes. The listener requires exact loopback host and same-origin POST. Requests have a size cap; each instance permits one proof in flight and eight proof starts a minute, without storing address-based keys. A timed-out response returns no proof and retains the slot until the old bounded reader drains. Preview body limits and caps are not a substitute for separately approved production ingress, edge rate limiting, origin configuration, retention/privacy review and hosted verification.

Run `node --test app/native-public-participant.test.cjs` and optionally `app/native-public-participant-browser.cjs` with the existing Chromium runner environment. Tests use three synthetic rounds on one fixture listener (two ordinary plus one rehearsal), verify current behavior through normal forms, and load the official public sample route without making an official read. Before public launch, approve the participant-only hosting boundary separately and verify the official sample and a distinct real shared round from an outside fresh browser. A separately approved organizer-to-public link origin and live independent organizer workflow are still needed. Do not publish the local organizer desk or strip its loopback guard.

## Explicit HTTPS participant origin

This is an optional startup setting, not deployment. Set the same canonical
`ROUND_PUBLIC_PARTICIPANT_ORIGIN` on the private organizer and the isolated
participant backend, for example `https://roundclose.example` (no trailing
slash, URL path, credentials, query, or fragment). With the private current
round check enabled, its receipt-verified organizer export then generates
a direct link at that configured origin. Without it, the existing local
workflows are unchanged. A forwarded Host or protocol never chooses the
link destination, changes the configured origin, or opens private routes.

The participant backend still listens on loopback only, validates the exact
configured Host and POST Origin, and serves only its existing read-only
participant routes. The setting does not provision TLS, DNS, a tunnel, or
hosting. An approved, separately configured HTTPS ingress must point only at
this isolated participant backend, never at the private organizer server.
Configure production ingress and abuse limits independently before external
access. A configured HTTPS visitor accepts pasted links only from the same
origin; the local-only paste convenience stays in the local preview.

`app/native-participant-https-browser.cjs` is an offline browser test using
a throwaway loopback HTTPS fixture, OpenSSL, and the existing Chromium runner.
It opens unmodified organizer-issued links for two distinct synthetic rounds
in a fresh signed-out browser. Its synthetic certificate is trusted only for
the test session. It proves local link composition and isolation, not public
DNS or TLS, a hosted live Testnet read, or live organizer signing.
