# Issuer contract

Mosaic and the [guest consumer](../guest/README.md)
use this library from the same workspace.

1. Authenticate the owner. Read the current `platform.operator.AppPermissions`
   from this installation. The issuer identity comes from
   `platform.browser.session_issuer` and the installation from
   `page.scope.install_id`. Resolve the selected key, interface and callable
   against that page with `invitations.serving(issuer, page, choice)`.
   Birth is the member incarnation in `AppScope.birth`. Reacquire the page
   and check the whole selection again on every call or delivery.
2. Keep the authenticated `platform.operator.AppRecipient` stable across
   reconnects. Pass it unchanged to `guest_reader` or `guest_handoff` and to
   `invitations.guest(issuer, recipient)`. The latter returns the same
   principal as `invitations.authenticated(caller)` in a Runner receiver.
   Calendar can use its subject for the reader subscription.
3. Issue with a fresh nonce and expiry. Call `redeem` once. When a reply is
   lost, `recover` with the same entry and authenticated claimant. For an
   unnamed recipient, the owner must `confirm` the exact pending pairing.
   Only `Accepted` authorizes first use. Check `authorized` again for every
   request including each subscription pull. A saved receipt alone grants
   nothing.
4. Retain the host guest handle at the issuer. On withdrawal stop forwarding,
   commit `revoke` durably and end the host approval with
   `platform.browser.end_guest`. Keep withdrawal pending if either result
   is unknown. An upgrade, a replacement and a restored copy each require fresh
   selection. A host restart does not.

The exact package law is
`keld.hirsel.ai/invitations@1/invitations/independent_redemptions_under_power_cuts`.
