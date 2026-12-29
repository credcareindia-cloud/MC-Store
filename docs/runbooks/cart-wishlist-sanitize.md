# One-off cart and wishlist data normalization

## When to run

Run only after PR #8 and PR #9 are merged and deployed to the storefront, and only after Shibin has confirmed a Neon database snapshot and approved the run. Do not run it before then.

Rehearse the full procedure on a separate Neon branch first.

The script normalizes `carts.cart_data` (array of `menuItem` entries, or an object with `items`) and `wishlists.product_data` (one product object), keyed by each table's `id`. Both columns are created as `JSONB`. The script also accepts `json` and text storage, including JSON encoded twice. Rows that cannot be parsed are counted and left unchanged.

Use Node.js 24 and run from the repository root. The script reads the connection only from `DATABASE_URL`. Set it privately in the shell; do not print it or enable shell tracing. Use a **direct**, non-pooled Neon connection because apply mode takes a session-level advisory lock.

## Database access

Create a dedicated short-lived role that is not a member of `neon_superuser`. A database administrator can run:

```sql
CREATE ROLE mc_cart_wishlist_normalize LOGIN;
-- Set a password securely, for example with psql \password mc_cart_wishlist_normalize.
ALTER ROLE mc_cart_wishlist_normalize VALID UNTIL '2099-01-01 00:00:00+00';
```

Replace the expiry with a time a few hours after creating the role. Replace the database name if needed, then grant access:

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

Every apply run creates a new timestamped JSONL backup and verifies it before writing to the database. If the backup fails, the run stops without writing. The file contains the primary key, original value and normalized value of each affected row. Keep it private, outside the repository, and do not attach it to tickets or logs.

## 2. Dry run

```bash
node "$S"
```

Dry run is the default and uses a read-only transaction. Record the counts: `total`, `would_change` and `parse_failed`.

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

Expect `would_change=0`. Rows with a nonzero `concurrent_skipped` count were changed by another process during the run; a fresh pass from the beginning handles them. Rows counted under `parse_failed` were left unchanged and need a separate review. Check that storefront carts and wishlists still load and save normally.

## 6. Rollback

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

Clear `DATABASE_URL`, `CONFIRM_SANITIZE` and `CONFIRM_ROLLBACK` from the shell. Retain backups only for the approved recovery period, then delete them securely.
