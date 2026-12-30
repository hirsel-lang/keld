# Calendar

Calendar runs as an installed Place. From the Keld workspace root, pack
`calendar/app.hirsel` and install member `calendar` using the
[Hub installer](../os/API.md#install-an-app). It has a Wire endpoint and
no page of its own.

## Share a calendar

1. Give Ben the entries `main/create`, `main/subscription` and `main/read`.
   Restrict create access before the first event. The first successful
   creation saves the key's name as the owner in the same commit as event 1.
2. Give Jo `main/read` on Calendar. Ben then enables Jo with a subscription
   change. The map key is the UTF-8 bytes of Jo's exact Keld key name.
   The query checks both the Keld rule and the calendar's reader list.
3. Start Jo's cursor at zero. Advance by one on `Some`, retain the cursor on
   `None` and stop on `Error`. Events arrive in creation order.
4. To withdraw Calendar access, Ben disables Jo's name. Subsequent reads
   fail at every cursor, including cursors saved before withdrawal. The Hub
   can also withdraw the key entirely. Replacing a key with another under
   the same name preserves the reader setting.

| Entry | Input | Answer |
| --- | --- | --- |
| `main/create` | One-entry `Map[u64, String]` from UTC Unix milliseconds to a nonblank title of at most 512 UTF-8 bytes | Recovered `Result[u64, String]` with the one-based event number |
| `main/subscription` | One-entry `Map[Bytes, bool]` from a key name to enabled or disabled | Recovered `Result[bool, String]` with the resulting setting |
| `main/read` | `u64` count of events already consumed | Query value `Result[Option[Map[u64, String]], String]` |

Retry an uncertain write with the original caller, stream and position.
A new request can create another event with the same time and title.

## Check

```sh
hirsel test --all calendar/place --exact local/calendar@1/main/read_only_until_withdrawal --frozen --grant Tasks --package-store "$STORE"
```

The test exercises the registered operation bodies over a Store across
simulated power cuts. It checks owner-only writes, reader withdrawal and
reopening. The [two-machine check](../tests/two-hosts/README.md) covers
the shared Wire binder with Guestbook.
