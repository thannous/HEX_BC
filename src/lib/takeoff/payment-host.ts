export function takeoffPaymentHostId(hostId: string) {
  // The installation ID is UUIDv4. UUIDv8 identifies its explicit-payment queue.
  // Postgres maps both IDs back to the UUIDv4 when locking the Mac.
  return hostId.replace(/^(urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-)4/, (_, prefix: string) => `${prefix}8`);
}
