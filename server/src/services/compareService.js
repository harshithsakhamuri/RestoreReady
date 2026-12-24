// Turns a list into a Map of ID -> fingerprint, so each lookup is fast.
function toMap(entries) {
  const map = new Map();
  for (const { id, fingerprint } of entries) {
    if (map.has(id)) throw new Error(`Duplicate document ID: ${id}`);
    map.set(id, fingerprint);
  }
  return map;
}

export function compareFingerprints(expected, restored) {
  const expectedMap = toMap(expected);
  const restoredMap = toMap(restored);
  const missing = [];
  const changed = [];

  for (const [id, fingerprint] of expectedMap) {
    if (!restoredMap.has(id)) missing.push(id);
    else if (restoredMap.get(id) !== fingerprint) changed.push(id);
  }
  const extra = [...restoredMap.keys()].filter((id) => !expectedMap.has(id));

  const passed = missing.length === 0 && extra.length === 0 && changed.length === 0;
  return { missing, extra, changed, passed };
}
