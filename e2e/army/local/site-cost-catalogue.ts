import assert from "node:assert/strict";

type Snapshot = { proposal: { as_of: string; fingerprint: string } };

// product_reference_price_proposal includes PostgreSQL current_date in
// the signed JSON. A midnight crossing must change both date and digest,
// without changing any pricing field, offer, supplier or catalogue row.
export function observeSiteCatalogue<T extends Snapshot>(read: () => Promise<T>,
  utcDay = () => new Date().toISOString().slice(0, 10)) {
  let baseline: T | undefined;
  const checkedRead = async () => {
    const started = utcDay();
    const snapshot = await read();
    const { as_of, fingerprint } = snapshot.proposal;
    assert.ok(as_of === started || as_of === utcDay(), "Unexpected reference price date");
    assert.match(fingerprint, /^[0-9a-f]{32}$/);
    return snapshot;
  };
  return async () => {
    const current = await checkedRead();
    if (!baseline) baseline = current;
    if (current.proposal.as_of !== baseline.proposal.as_of) {
      const { as_of, fingerprint } = current.proposal;
      assert.ok(as_of > baseline.proposal.as_of, "Reference date went backwards");
      assert.notEqual(fingerprint, baseline.proposal.fingerprint);
      assert.deepStrictEqual(current, { ...baseline, proposal: { ...baseline.proposal, as_of, fingerprint } });
      // Confirm the entire new dated response independently, then keep
      // requiring exactly that digest for every other read of the day.
      assert.deepStrictEqual(await checkedRead(), current);
      baseline = current;
    } else {
      assert.deepStrictEqual(current, baseline);
    }
    return current;
  };
}
