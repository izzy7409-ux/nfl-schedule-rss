/* Shared PRP/QSS presentation state. Never writes to the supporter feed. */
(function(root) {
  'use strict';
  function timestamp(row) {
    const v = row?.createdAt ?? row?.id;
    const n = Number(v);
    if (v && Number.isFinite(n)) return n >= 1e9 && n < 1e12 ? n * 1000 : n;
    return Date.parse(v) || 0;
  }
  function identity(row) {
    if (!row) return '';
    if (row.eventId) return String(row.eventId);
    const time = timestamp(row);
    return JSON.stringify([time || row.id, row.channelId || row.name, row.type, row.value]);
  }
  function createSupporterSpotlight({onChange = () => {}, now = Date.now, schedule = setTimeout, cancel = clearTimeout} = {}) {
    const seen = new Map();
    let initialized = false, wasEnabled = false, highWater = 0, current = null, timer;
    function clear() {
      if (timer !== undefined) cancel(timer);
      timer = undefined; current = null;
    }
    function update(rows = [], enabled = false) {
      if (!Array.isArray(rows)) rows = [];
      const unseen = rows.slice(0,3).find(r => r?.name && !seen.has(identity(r)) &&
        (!timestamp(r) || (!highWater || timestamp(r) >= highWater) && now() - timestamp(r) < 120000));
      for (const r of rows.slice(0,20)) {
        if (!r?.name) continue;
        highWater = Math.max(highWater, timestamp(r));
        if (!seen.has(identity(r))) seen.set(identity(r), true);
      }
      while (seen.size > 250) seen.delete(seen.keys().next().value);
      if (!enabled || !wasEnabled || !initialized) clear();
      else if (unseen) {
        clear(); current = unseen;
        timer = schedule(() => { timer = undefined; current = null; onChange(null); }, 10000);
      } else if (current) {
        current = rows.find(r => identity(r) === identity(current)) || current;
      }
      initialized = true; wasEnabled = enabled;
      return current;
    }
    return {update, active:() => current};
  }
  createSupporterSpotlight.identity = identity;
  if (typeof module !== 'undefined' && module.exports) module.exports = createSupporterSpotlight;
  else root.createSupporterSpotlight = createSupporterSpotlight;
})(typeof window === 'undefined' ? globalThis : window);
