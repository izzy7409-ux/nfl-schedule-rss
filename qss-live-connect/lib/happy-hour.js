'use strict';
const { randomUUID } = require('node:crypto');

const validCents = n => Number.isSafeInteger(n) && n >= 1 && n <= 1000000;
function normalize(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: value.enabled === true,
    count: Number.isSafeInteger(value.count) && value.count >= 0 ? value.count : 0,
    episode: typeof value.episode === 'string' ? value.episode.slice(0, 36) : '',
    activeSince: Number.isFinite(value.activeSince) ? value.activeSince : 0,
    superChatCents: validCents(value.superChatCents) ? value.superChatCents : 999,
    tipCents: validCents(value.tipCents) ? value.tipCents : 1000,
    countedIds: Array.isArray(value.countedIds) ? value.countedIds.filter(id => typeof id === 'string') : []
  };
}

function change(raw, action, options = {}, now = Date.now()) {
  const state = normalize(raw);
  const { enabled, superChatCents, tipCents } = options;
  switch (action) {
    case 'saveHappyHourThresholds':
      if (!validCents(superChatCents) || !validCents(tipCents)) throw Error('Enter both minimums in USD, from $0.01 to $10,000.');
      return { ...state, superChatCents, tipCents };
    case 'setHappyHourEnabled':
      if (typeof enabled !== 'boolean') throw Error('Choose on or off.');
      return enabled === state.enabled ? state : { ...state, enabled, activeSince: enabled ? now : 0 };
    case 'resetHappyHour':
      return { ...state, count: 0, episode: randomUUID(), activeSince: state.enabled ? now : 0, countedIds: [] };
    case 'addHappyHour': return { ...state, count: Math.min(Number.MAX_SAFE_INTEGER, state.count + 1) };
    case 'undoHappyHour': return { ...state, count: Math.max(0, state.count - 1) };
    default: throw Error('Unknown Happy Hour action.');
  }
}

function record(raw, event, id) {
  const state = normalize(raw);
  if (!state.enabled || !id || state.countedIds.includes(id)) return state;
  const stamp = typeof event.createdAt === 'number' ? event.createdAt
    : Date.parse(String(event.createdAt || '').replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/, '$1T$2Z'));
  // Provider timestamps have one-second precision. Allow an event within the
  // activation second, but never backfill events from earlier seconds.
  if (Number.isFinite(stamp) && stamp < Math.floor(state.activeSince / 1000) * 1000) return state;
  const money = (event.kind === 'donation' || event.kind === 'superchat' && event.label !== 'SUPER STICKER')
    && event.currency === 'USD' && Number.isFinite(event.amount) && event.amount * 100 >= (event.kind === 'superchat' ? state.superChatCents : state.tipCents) - 1e-9;
  const gifts = event.kind === 'membership' && event.giftBatch === true
    && Number.isSafeInteger(event.giftCount) && event.giftCount >= 2;
  if (!money && !gifts) return state;
  return { ...state, count: Math.min(Number.MAX_SAFE_INTEGER, state.count + 1), countedIds: [...state.countedIds, id] };
}

const publicView = ({ enabled, count, episode, superChatCents, tipCents }) => ({ enabled, count, episode, superChatCents, tipCents });
module.exports = { normalize, change, record, publicView };
