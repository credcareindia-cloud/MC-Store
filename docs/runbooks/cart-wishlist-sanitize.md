# One-off cart and wishlist data normalization

## When to run

Run only after PR #8 and PR #9 are merged and deployed to the storefront, and only after Shibin has confirmed a Neon database snapshot and approved the run. Do not run it before then.

Rehearse the full procedure on a separate Neon branch first.

The script normalizes `carts.cart_data` (array of `menuItem` entries, or an object with `items`) and `wishlists.product_data` (one product object), keyed by each table's `id`. Both columns are created as `JSONB`. The script also accepts `json` and text storage, including JSON encoded twice. Rows that cannot be parsed are counted and left unchanged.

Use Node.js 24 and run from the repository root. The script reads the connection only from `DATABASE_URL`. Set it privately in the shell; do not print it or enable shell tracing. Use a **direct**, non-pooled Neon connection because apply mode takes a session-level advisory lock.

For any non-local database, append `?sslmode=verify-full` (recommended) or `?sslmode=require`. Both enforce certificate and hostname verification using trusted certificate authorities. The script rejects the URL before connecting if TLS verification is disabled or if the URL contains `host` or `hostaddr` overrides. Local connections are limited to `localhost`, `127.0.0.1`, `::1`, and Unix sockets encoded as the URL host (for example `postgresql://user@%2Ftmp%2Fsocket/database`).

## Database access

Create a dedicated short-lived role that is not a member of `neon_superuser` or any other role. A database administrator can run:

```sql
CREATE ROLE mc_cart_wishlist_normalize LOGIN;
-- Set a password securely, for example with psql \password mc_cart_wishlist_normalize.

-- Expire the login four hours from now.
DO $$
BEGIN
  EXECUTE format(
    'ALTER ROLE mc_cart_wishlist_normalize VALID UNTIL %L',
    (now() + interval '4 hours')::text
  );
END $$;
```

To see the expiry time beforehand, run `node -e "console.log(new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString())"`.

After connecting, the script prints a privilege report and stops if the role or its privileges differ from those below. The expected role defaults to `mc_cart_wishlist_normalize`; use `--expected-role <name>` only to select another equally restricted role. PostgreSQL's default `TEMP` permission on the database is reported as informational.

Replace the database name if needed, then grant access:

```sql
GRANT CONNECT ON DATABASE ecommerce_db TO mc_cart_wishlist_normalize;
GRANT USAGE ON SCHEMA public TO mc_cart_wishlist_normalize;
GRANT SELECT (id, cart_data) ON public.carts TO mc_cart_wishlist_normalize;
GRANT SELECT (id, product_data) ON public.wishlists TO mc_cart_wishlist_normalize;
```

This is enough for the initial dry run. Before applying, add:

```sql
GRANT UPDATE (cart_data) ON public.carts TO mc_cart_wishlist_normalize;
GRANT UPDATE (product_data) ON public.wishlists TO mc_cart_wishlist_normalize;
```

PostgreSQL requires UPDATE privilege on at least one column for the row locks used during apply. No CREATE, INSERT, DELETE or sequence privileges are needed. The backup is a local file.

## 1. Prepare the backup location

```bash
export BACKUP_DIR="$HOME/mc-store-cart-wishlist-backup"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
export CHECKPOINT="$BACKUP_DIR/checkpoint.json"
S="scripts/oneoff/sanitize-cart-wishlist.ts"
```

Every apply run creates a new timestamped JSONL backup and verifies it before writing to the database. If the backup fails, the run stops without writing. The file contains the primary key, original value and normalized value of each affected row. Keep it private, outside the repository, and do not attach it to tickets or logs. The script refuses to write backups, checkpoints or review files inside any Git worktree.

The operator running the script holds these files on their own workstation, in `$HOME/mc-store-cart-wishlist-backup` (directory mode `700`, files mode `600`). Store this directory on an encrypted disk or in an encrypted volume. Do not copy it to shared drives, cloud sync folders or messaging apps. Record the operator's name and the scheduled deletion date in a private operations record.

## 2. Dry run

```bash
node "$S"
```

Dry run is the default and uses a read-only transaction. Record the counts: `total`, `would_change` and `parse_failed`. The session uses a 5-second lock timeout and a 60-second statement timeout, and prints progress as counts only. If a required table is missing, the script exits with an error.

## 3. Canary

```bash
CONFIRM_SANITIZE=yes node "$S" --apply --backup-dir "$BACKUP_DIR" --limit 50 --checkpoint "$CHECKPOINT"
```

`--limit 50` scans at most 50 rows across both tables, starting with carts. Writes happen in separate transactions of 500 rows each (adjustable with `--batch-size`). Check the storefront carts and wishlists before continuing.

## 4. Full run

Continue from the canary:

```bash
CONFIRM_SANITIZE=yes node "$S" --apply --backup-dir "$BACKUP_DIR" --checkpoint "$CHECKPOINT" --resume
```

The checkpoint advances by primary key after each committed batch. If a run is interrupted, use the same `--resume` command. To start a fresh full pass instead, omit `--checkpoint` or choose a new checkpoint path. Repeating the script is safe because already normalized rows are skipped. Manual cursors are also available: `--carts-after <id>` and `--wishlists-after <id>`.

Keep every backup file from the canary and subsequent runs.

## 5. Verification

```bash
node "$S" --dry-run
```

Expect `would_change=0`. Rows with a nonzero `concurrent_skipped` count were changed by another process during the run; a fresh pass from the beginning handles them. Rows counted under `parse_failed` were left unchanged; review them privately as described below. Check that storefront carts and wishlists still load and save normally.

### Private review of rows that could not be parsed

If `parse_failed` is greater than zero, export only the table names and primary-key IDs:

```bash
node "$S" --dry-run --failed-ids "$BACKUP_DIR/cart-wishlist-failed-ids.jsonl"
```

Name one authorized reviewer in the private operations record. That reviewer inspects the listed rows through an approved private database session and records, for each ID, whether to **fix** the row or **leave** it unchanged. Any fix needs separate approval. After a fix, run the dry run again and, if approved, the cleanup.

Never paste row contents, customer details or the review file into tickets, pull requests, email or chat. Report only aggregate counts. Delete the review file together with the backups.

## 6. Rollback

The backup header records the Neon endpoint ID (or the local host and port) and the database name. Rollback refuses to run unless both match the connected database. Restore only to the same endpoint and database from which the backup was taken.

Each backup is independent. Roll back from the newest backup to the oldest. Preview first:

```bash
node "$S" --rollback "$BACKUP_DIR/<backup-file>.jsonl"
```

Then apply:

```bash
CONFIRM_ROLLBACK=yes node "$S" --rollback "$BACKUP_DIR/<backup-file>.jsonl" --apply
```

Rollback restores a row only if it still contains the normalized value written by that run. It skips rows that users changed or deleted afterwards. Restoring the backup reintroduces the original stored data, so use it only when necessary; the Neon snapshot is the broader recovery option.

## 7. After completion

```sql
REVOKE ALL ON public.carts, public.wishlists FROM mc_cart_wishlist_normalize;
REVOKE ALL ON SCHEMA public FROM mc_cart_wishlist_normalize;
DROP OWNED BY mc_cart_wishlist_normalize;
DROP ROLE mc_cart_wishlist_normalize;
```

Clear `DATABASE_URL`, `CONFIRM_SANITIZE` and `CONFIRM_ROLLBACK` from the shell. The operator remains responsible for the backup files until they are deleted.

## 8. Backup retention and deletion

Retain backup files for **14 days after the cleanup has been verified**, then delete them. If a rollback or an unresolved review is in progress at that point, record the reason privately and get approval for a short extension; otherwise delete on schedule.

The operator deletes the canary and full-run backups, checkpoint and review files:

```bash
ls -l "$BACKUP_DIR"
shred -u -z "$BACKUP_DIR"/cart-wishlist-backup-*.jsonl
for f in "$BACKUP_DIR/checkpoint.json" "$BACKUP_DIR"/cart-wishlist-failed-ids*.jsonl; do
  [ ! -f "$f" ] || shred -u -z "$f"
done
rmdir "$BACKUP_DIR"
```

On macOS, where `shred` is not available, remove the same files with `rm -P`, or delete the encrypted disk volume used for these files. Overwriting files cannot guarantee removal on SSDs or snapshot-based storage, which is why encrypted storage is recommended. Also delete any approved copies. Record only the deletion date and the operator's name.
