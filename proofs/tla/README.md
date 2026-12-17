# HirselOS bounded safety checks

Run from the repository root with Java and the absolute path to the TLC 1.8.0 jar in `TLA_JAR`. Each invocation uses a fresh scratch copy. TLC writes its metadata and any counterexample there.

```bash
set -eu
for model in Codebase Allowance; do
  scratch=$(mktemp -d)
  cp "proofs/tla/$model.tla" "proofs/tla/$model.cfg" "$scratch/"
  (cd "$scratch" &&
    java -XX:+UseParallelGC -Xmx1g -cp "$TLA_JAR" \
      tlc2.TLC -workers 1 -metadir "$scratch/states" -config "$model.cfg" "$model.tla")
done
```

## Codebase

[Codebase](../../dev/codebase/lib/codebase.hirsel) supplies the write, propose and land transitions. [Auth](../../dev/codebase/lib/auth.hirsel) supplies the owner check. Two changes start with saved tips on one target. Each can write once more, either keeping its base or rebasing onto the current head. Three digest values allow repeated content at different generations. At most four proposals exist. Their abstract ids preserve identity and omit allocation order.

TLC checks proposal links and supersession, a single chain of owner receipts, return codes, and preservation of rows across refusal, replay and restart. A pending proposal can outlive target motion. A fresh call after a lost landing reply must use the exact predecessor and can succeed only while its receipt remains current. One client can retain a lost request across close and reopen while other calls intervene.

Successful writes and proposals assume an authorized editor and fresh tip. Write conflicts, write and propose retries, invalid targets, content and same-stream Runner recovery are outside this model. See the [API](../../dev/codebase/API.md) and [restart law](../../dev/codebase/lib/laws.hirsel).

## Allowance

[Accounts](../../accounts/place/limits.hirsel) serializes ledger commands. Two valid models have quotas of two and one. Three fingerprints and four edits cover duplicate and exhausted claims, pause and resume, replacement and disconnect. Claims can carry any earlier generation or either model. A client can review an allowance of one call, defer confirmation and retry the same edit indefinitely.

TLC checks that review preserves the ledger, each edit advances the generation once, and only a fresh enabled claim consumes capacity. Spending can change usage between review and confirmation without invalidating the edit. A successful replacement clears reservations. A delayed confirmation with the old generation must leave subsequent usage intact. Pause and resume preserve reservations.

Both models assume atomic durable steps and omit encoding, authentication machinery, storage faults, provider execution and liveness. They check finite abstractions. They do not establish that the implementation refines them.
