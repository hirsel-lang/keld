# A guestbook on two machines

Run from the root of the Keld checkout to test. The workstation is B. It needs
a Linux x86-64 Node.js executable on its PATH and SSH access to one disposable
Linux x86-64 pool server, A. Both machines need
the same Hirsel kit, Bubblewrap, a systemd user manager with delegated memory
and PID controllers, and Python 3 to mark the delegated cgroup.

Pin the current shared kit before building the runner. The same executable must
be available on both machines for the duration of a run.

```bash
export HIRSEL=$(readlink -f "$HOME/.cache/hirsel/self-host/hirsel")
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
mkdir -p out
(cd tests/two-hosts && "$HIRSEL" build . --frozen --grant Exec=host -o "$OLDPWD/out/keld-two-hosts")
```

Use `sharing` for the focused run of `join`, `rights`, `lost-reply`, `restart` and `update`
on a single disposable installation. Set `KELD_HOSTS` to one unreserved pool hostname with
that kit, or leave it unset to select the first matching server from `pick-box 4`.

```bash
out/keld-two-hosts sharing 42
```

Use `out/keld-two-hosts CHECK [SEED]` to run any row alone. The unsigned
decimal seed defaults to zero. It determines line text and add IDs. All keys
come from fresh randomness. A failure or unavailable check exits nonzero. Read
`out/keld-two-hosts.log` for step timings in monotonic milliseconds.

| Check | What the check verifies |
| --- | --- |
| `join` | B presents a key to the Hub on A, connects directly to the guestbook, adds a line and sees its name and text. |
| `rights` | A read-only key cannot add lines. The owner limits the writer to the newest line. The writer cannot lift that limit. The Place refuses an unissued credential. With two live subscriptions, withdrawing one key ends only its session with Wire close code 4402. The Place refuses its saved credential on a direct reconnect and the Hub refuses a new sign-in. The second subscription still receives the next line. |
| `restart` | A stops and starts its host process. The same key still reads every line. |
| `update` | The installer publishes edition 2 from a new archive. The receipt must name the same Place. B must see edition 2 with all the old lines. |
| `move` | Drain node 1 to trigger relocation, then reopen it. Confirm the guestbook on node 2 and read every line with the original key. |
| `drain` | Drain the occupied host, wait for the drain receipt and check the book on the other machine. |
| `fork` | Check the default tenant quota and inspect the deployed Hub. The Hub lacks a fork entry, so this check exits nonzero without testing a fork. |
| `restore` | Stop A, back up the guestbook, restore into empty state on A and adopt on a clean host. Compare its served rows to the rows before backup. |
| `lost-reply` | Discard the result of an add. Check the commit independently, resend the same ID and require the original position and exactly one copy. |

The program checks that the two boot IDs differ and verifies the kit revision
and executable digest. It sends the working copies of tracked files and this runner to A.
Stage added and deleted files before testing. A connection or setup failure
is reported once, before any individual checks run.
It also sends B’s Node.js executable to build the Hub pages. A builds the
Hub recipe, installer and visitor and sends back only the visitor binary.
A keeps the owner key. B registers each visitor key by its hash and uses that
key to sign in over SSH tunnels to the Hub and the guestbook. The visitor
addresses the Hub as `hub.keld.test` and the guestbook by its published
hostname. Both sandboxes mount the target of the system resolver configuration
read-only so names under `*.apps.localhost` resolve to loopback. The tunnels
exercise the loopback proxy path without public DNS or TLS certificates.

Each check starts by adding its own line and reading the complete page.
`all` includes the fork check and shares a Directory deployment for the checks
that can use it. Each Fleet check starts a separate two-node deployment with a
disposable bucket on A.
The same pair of machines carries the bucket and Fleet traffic over SSH. The
first timing in each deployment includes builds and installation, which can
take several minutes. The services and their state are temporary.
