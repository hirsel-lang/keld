# Issuer access for Jo

Each installation keeps one issuer-side `Grant` per accepted invitation ID.
Only the issuer holds the operator key, the receipt, the installed selection
and the in-memory guest handle. Mosaic stores its own invitations. Calendar
uses the issuer's invitation Store.

## Host inputs

* Pass `with_owner` a paired `Owner` with its operator address, verified
  Ed25519 host pin, Catalog Store ID, enrolled public key, sealed transport
  signer and host capabilities. The callback receives the typed exchange
  for owner sessions, guest approval, queries, transactions and withdrawal.
  Each request opens a pinned operator QUIC stream
  with a ten-second deadline. A lost or multipart reply is unconfirmed.
* Use the authenticated owner's session issuer and the reviewed installation
  ID. Keep the **complete** approved `AppSelection` for each entry.
  For Calendar, issue and redeem through [invitations](../../../os/invitations/).
  Derive the claimant with `invitations.guest` from the recipient authority
  and subject authenticated by the issuer. Never take that pair from the QR.
* After durable acceptance, call `retain(receipt, choice)` once. On reconnect
  recover the receipt and look up its retained grant. A lost approval reply
  leaves that grant closed to further use. Avoid issuing another code.
* For issuer-managed invitations call
  `approve(mut grant, db, tables, clock, session, recipient, target,
  until_ms, exchange)`. The exclusive Unix millisecond deadline is bounded
  by five minutes and any earlier host review expiry. The invitation's
  claim deadline and the guest session deadline are separate.
* For a published child, pass `Site(publication, origin)` from the manager's
  bound endpoint and reviewed HTTPS initiating Origin. Privately deliver
  only `Approval.form` to that recipient. Submit a form with method POST
  and field `code` to the exact returned URL from that Origin within 30
  seconds and before expiry. Keep form and code out of logs, query strings,
  QR data and caches. Front's cookie opens assets only.
* Use `Reader` for a direct hosted Query such as `calendar.read`. Ben must
  first establish ownership and enable `Approval.caller.subject` through
  [Calendar's subscription operation](../../../calendar/README.md).
  Authenticate Jo anew for each `pull(grant, db, tables, clock, recipient,
  args, exchange)`. Encode Calendar's cursor as a Hirsel `u64`. Decode its
  one returned value before advancing. No caller, key or offer travels in
  the query arguments.
* Stop forwarding on withdrawal. Revoke the invitation durably, call
  `end(mut grant, exchange)` and also disable the Calendar subscription
  through Ben. Keep withdrawal pending on a lost reply. Retry the same
  handle. Closing the owner App session alone leaves guest access active.

## Recovered Mosaic strokes

1. Obtain the accepted `invitations.Receipt` from Mosaic's `invite_guest`
   redemption or recovery. The receiver checks the stored invitation during
   the stroke. Keep the original authenticated `AppRecipient` across grants.
2. Use `retain(receipt, choice)` with the exact installed `mosaic` member,
   `drawing` interface and recovered `sketch_small` transaction. Call
   `approve_sketch(mut grant, clock, session, recipient, publication, origin,
   until_ms, exchange)`. Deliver the one-use form as above. The host requires
   successful redemption before it will issue a write.
3. For each new action create a fresh 16-byte operation ID. Call
   `begin_stroke(grant, operation, device, pixels)` once and retain the
   resulting `Stroke` before sending. The operation also identifies
   `Paint.request`. The client sends all requested pixels to the receiver.
4. Authenticate the recipient on each attempt and call
   `submit_stroke(mut stroke, grant, clock, recipient, exchange)`. After a
   lost issue or dispatch reply, retry with the **same Stroke and Grant**.
   `stream_id(stroke)` exposes the host request ID after issuance. A changed
   request ID stops dispatch. Only `Ok(Ok(Applied(receipt)))` confirms a
   stroke. Handle clashes and receiver errors separately. An unresolved
   Runner outcome cannot confirm a commit.
5. On withdrawal stop forwarding immediately, call `end(mut grant, exchange)`
   and complete the owner's durable `invite_owner` withdrawal. A lost close
   reply blocks new strokes and recovery while the issuer retries closure.

The install worker checks paired profiles and installed selections. The
guest adapter still needs those values from the live worker, the manager's
publication, authenticated form delivery and the receiver's invitation exchange. The Hub admin JWKS cannot supply those.

## Focused check

Use a shared kit containing Hirsel `1736e36f1f6f`. From a Keld snapshot on the
selected build host, stage the same packed invitation dependency as Mosaic
in a scratch workspace. The locked fetch admits that archive before the
frozen test.

```sh
(
  set -eu
  export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
  export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel" HIRSEL_MAX_JOBS=8
  mkdir -p "$HOME/.cache/hirsel-scratch"
  work="$(mktemp -d "$HOME/.cache/hirsel-scratch/keld-guest.XXXXXXXX")"
  trap 'rm -r -- "$work"' EXIT
  mkdir -p "$work/guest/.hirsel"
  cp tests/journey-hosts/guest/* "$work/guest/"
  cp mosaic/place/invitations.hpkg "$work/guest/.hirsel/"
  cd "$work"
  "$HIRSEL" fetch guest --locked
  "$HIRSEL" test guest --frozen --grant Tasks --test-timeout 300 --all \
    --exact local/journey_guest@1/guest/recover_guest_stroke
)
```

The stroke law decodes pinned requests and scripts operator replies for 16
and 17 cells, lost replies, mismatched streams, unresolved outcomes, a
second claimant and withdrawal. It tests the client protocol. A live
Mosaic commit, browser redemption and enrollment require installed hosts.
Use `local/journey_guest@1/guest/issuer_approved_delivery` for the separate
scratch Store, reader and form check.
