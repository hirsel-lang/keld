# Issuer contract

Pack the independent workspace offline with `hirsel pack os/invitations -o invitations.hpkg`.
Mosaic pins that checked archive in its own workspace. Refresh it from this
source after package changes and update the dependency root and lock in
both Mosaic and the [guest consumer](../../tests/journey-hosts/guest/README.md).
Run `hirsel fetch place` from Mosaic once to populate the package store before
a frozen build. No registry or network publication is involved.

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
   is unknown. A replacement serving generation requires fresh selection.

The exact package law is
`keld.hirsel.ai/invitations@1/invitations/independent_redemptions_under_power_cuts`.
