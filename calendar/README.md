# Calendar

Pack from this directory with `hirsel pack app.hirsel -o calendar.hpkg --frozen`.
The App has one hosted Process member, `calendar`, and one Runner interface,
`agenda`. It has no browser surface, wire credential binder or embedded keys.
The installing host supplies the member recipe and normal App consent. Discover
each operation from the current permission projection for this installation.
Bind the exact key, interface and operation identity. Never select by ordinal.

## Owner and recipient

1. Give Ben alone the create and subscription offers. His first successful
   `calendar.create` pins the Runner caller for the calendar in the same commit
   as event 1. Restrict create before the first call. The receiver cannot infer
   who owns a blank installation. Subsequent changes require that same caller
   and a Runner-bound transaction grant.
2. Select only `calendar.read` in Jo's invitation. The issuer owns redemption
   and session withdrawal. After verifying the accepted receipt against the
   current issuer, birth, activation, projection, generation and claimant with
   `os/invitations`, use the authenticated guest's
   `runner.permission_caller(context).subject` for Ben's subscription change.
   Never take a claimed subject from a phone. An invitation receipt by itself
   cannot call Calendar. The host must bind the guest to the selected offer.
3. Start Jo's cursor at zero. Request the next event for each delivery. A live
   host selection and a stored reader entry are both required. The query checks
   the reader and event in one snapshot and exposes no raw table slots. This is
   a pull subscription. Each host invocation returns a single answer.
4. To withdraw, remove the reader through Ben's subscription operation and
   withdraw the issuer's session. Keep withdrawal pending until both are
   acknowledged. After removal, every cursor returns a denial, including one
   saved before removal. Create a new event and check its title through Ben's
   own read. Reopening a Store preserves the removal. A restored older Store
   still needs the host's independent serving generation fence.

| Checked key | Input | Reply |
| --- | --- | --- |
| `calendar.create` | One-entry `Map[u64, String]` from UTC Unix milliseconds to a nonblank title of at most 512 UTF-8 bytes | Recovered `Result[u64, String]` with the new one-based event number |
| `calendar.subscription` | One-entry `Map[Bytes, bool]` from the 32-byte Runner subject to enabled or disabled | Recovered `Result[bool, String]` with the resulting setting |
| `calendar.read` | `u64` count of events already consumed, in creation order | Query value `Result[Option[Map[u64, String]], String]`. Advance by one on `Some`, retain the cursor on `None`, stop on `Error` |

Retry an uncertain write with the original host request identity. A new
request can create another event with the same time and title.

## Receiver law

```sh
hirsel test place --all --exact local/calendar@1/main/read_only_until_withdrawal --frozen --grant Tasks --test-timeout 300
```

The law joins the checked offers to Runner's description and exercises the
Store operations with caller fixtures across power cuts. It checks refusal
of an unbound create, invokes the owner mutation bodies directly without
minting grants, and reads through the registered query function. It does
not exercise guest pairing, QR redemption, transport or host consent. The
issuer runs outside this independent workspace.
