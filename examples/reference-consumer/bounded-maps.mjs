// In-memory stores in this example are bounded so anonymous traffic (for
// example repeated /login requests) cannot grow them without limit. A real peer
// keeps sessions in its own durable store with equivalent expiry and caps.

/** Insert, evicting the oldest entries when the map is at its cap. */
export function setBounded(map, key, value, cap) {
  map.delete(key);
  while (map.size >= cap) map.delete(map.keys().next().value);
  map.set(key, value);
  return map;
}

/** Remove entries whose expiry has passed; returns the number removed. */
export function sweepExpired(map, expired, now = Date.now()) {
  let removed = 0;
  for (const [key, value] of map) {
    if (expired(value, now)) { map.delete(key); removed++; }
  }
  return removed;
}
