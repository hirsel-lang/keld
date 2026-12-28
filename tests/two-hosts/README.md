# A guestbook on two machines

Run from the root of a clean Keld checkout. The workstation is B. It needs
a Linux x86-64 Node.js executable on its PATH and SSH access to one disposable
Linux x86-64 pool server, A. Both machines need
the same Hirsel kit, Bubblewrap, a systemd user manager with delegated memory
and PID controllers, and Python 3 to mark the delegated cgroup.

Pin a shared kit that builds this checkout. The Hub at Keld revision
`25ebed1` uses Hirsel revision `99e1a9366a92`.

```bash
export HIRSEL="$HOME/.cache/hirsel/self-host-kits/99e1a9366a92-9b1752d4-20261228194933/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
mkdir -p out
(cd tests/two-hosts && "$HIRSEL" build . --frozen --grant Exec=host -o "$OLDPWD/out/keld-two-hosts")
```

For the recurring sweep, keep `HIRSEL` pinned. Set `KELD_HOSTS` to an
single unreserved pool hostname with that kit, or leave it unset to select the
first matching server from `pick-box 4`.

```bash
out/keld-two-hosts all 42
```

Use `out/keld-two-hosts CHECK [SEED]` to run any row alone. The unsigned
decimal seed defaults to zero. It determines line text and add IDs. All keys
come from fresh randomness. A failure or blocker exits nonzero. Read
`out/keld-two-hosts.log` for step timings in monotonic milliseconds.

| Check | What the check verifies |
| --- | --- |
| `join` | B presents a key to the Hub on A, connects directly to the guestbook, adds a line and sees its name and text. |
| `restart` | A stops and starts its host process. The same key still reads every line. |
| `update` | The installer publishes edition 2 from a new archive. Opening the same Place makes its exposure again. B must see edition 2 with all the old lines. |
| `move` | Drain node 1 to trigger relocation, then reopen it. Confirm the guestbook on node 2 and read every line with the original key. |
| `drain` | Drain the occupied host, wait for the drain receipt and check the book on the other machine. |
| `fork` | Check the default tenant quota and inspect the deployed Hub. Without a fork operation the check reports blocked. Neither isolation nor quota enforcement is proved by reading limits. |
| `restore` | Stop A, back up the guestbook, restore into empty state on A and adopt on a clean host. Compare its served rows to the rows before backup. |
| `lost-reply` | Discard an add's Wire answer before decoding it. Check the commit independently, resend the same ID and require the original position and exactly one copy. |
| `removed-key` | Revoke a key while B follows the book. Its session must end within 15 seconds, another login must be refused and another key must still read. |

The program checks that the two boot IDs differ and verifies the kit revision
and executable digest. It sends the tracked working files and this program to
A, along with B’s Node.js executable to build the Hub pages. A builds the
Hub recipe, installer and visitor and sends back only the visitor binary.
A keeps the owner key. B gives A only the hashes of its visitor keys.
SSH forwards the Hub and guestbook loopback ports directly between A and B.

Each check starts by adding its own line and reading the complete page.
`all` shares a Directory deployment for the checks that can use it. Each Fleet
check starts a separate two-node deployment with a disposable bucket on A.
The same pair of machines carries the bucket and Fleet traffic over SSH. The
first timing in each deployment includes builds and installation, which can
take several minutes. The services and their state are temporary.
