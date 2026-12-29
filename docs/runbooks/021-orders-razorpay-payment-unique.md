# Orders Razorpay payment unique index (021)

These steps have not been run. Apply them only after review and approval.

1. Run the read-only pre-check scripts/021-orders-razorpay-payment-precheck.sql.
   Resolve any duplicate payment ids it reports before continuing.
2. Run scripts/021-orders-razorpay-payment-unique.sql on its own, outside a
   transaction block.
3. Check that the index is valid:

```sql
SELECT indisvalid FROM pg_index WHERE indexrelid = 'orders_razorpay_payment_id_uidx'::regclass;
```

Continue only if the result is true.

4. If the index does not exist or indisvalid is false, resolve any duplicates,
   remove the index and retry:

```sql
DROP INDEX CONCURRENTLY IF EXISTS orders_razorpay_payment_id_uidx;
```

Then re-run step 2 and repeat the check in step 3. Run each CONCURRENTLY
statement outside a transaction block.
