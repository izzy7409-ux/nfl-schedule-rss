(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QSSStreamlabsEvents = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
  function amount(message, micros) {
    const formatted = message.displayString || message.display_string || message.amountDisplayString || message.formatted_amount || message.formattedAmount;
    if (formatted) return text(formatted, 30);
    const raw = message.amountMicros ?? message.amount;
    if (raw === undefined || raw === null || raw === '' || !Number.isFinite(Number(raw))) return '';
    const value = Number(raw) / (micros ? 1000000 : 1), currency = text(message.currency || 'USD', 3).toUpperCase();
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value); }
    catch { return value.toFixed(2) + (currency ? ' ' + currency : ''); }
  }
  function membershipPrice(message) {
    // Memberships may contain a count rather than a monetary amount.
    // Only display a price when Streamlabs supplies formatted currency.
    const formatted = message.displayString || message.display_string || message.amountDisplayString || message.formatted_amount || message.formattedAmount;
    return formatted && /[$€£¥₹₩₽₺₴₪₦₱฿₫]|\b[A-Z]{3}\b/.test(String(formatted)) ? text(formatted, 20) : '';
  }
  function giftCount(message) {
    const candidates = [message.gifted_memberships, message.giftMembershipsCount, message.gift_count, message.quantity, message.count, message.amount];
    for (const candidate of candidates) {
      const count = Number(candidate);
      if (Number.isSafeInteger(count) && count > 0) return count;
    }
    return Array.isArray(message.children) && message.children.length ? message.children.length : null;
  }
  function items(event, clock) {
    if (!event || typeof event !== 'object') return [];
    const scope = text(event.for, 40), type = text(event.type, 30).toLowerCase();
    const messages = Array.isArray(event.message) ? event.message : [event.message];
    const result = [];
    messages.forEach(function(message, index) {
      if (!message || typeof message !== 'object' || message.isTest || message.isPreview || message.repeat) return;
      const memberType = ['subscription', 'sponsor', 'member', 'membership'].includes(type);
      const gift = scope === 'youtube_account' && (type === 'membershipgift' || memberType && Boolean(message.gifter));
      const name = text(gift && (message.gifter_display_name || message.gifter) || message.display_name || message.displayName || message.from_display_name || message.name || message.from, 40);
      if (!name) return;
      let kind, label, value, membershipGiftCount;
      if (scope === 'youtube_account' && type === 'follow') {
        kind = 'subscriber'; label = 'NEW SUB'; value = 'SUB';
      } else if (gift) {
        kind = 'membership'; label = 'GIFTED MEMBERS';
        const count = type === 'membershipgift' ? giftCount(message) : 1, price = membershipPrice(message);
        membershipGiftCount = count;
        if (price) { value = price; if (count) label = 'GIFTED ×' + count; }
        else value = count ? count + (count === 1 ? ' GIFT' : ' GIFTS') : 'GIFTED';
      } else if (scope === 'youtube_account' && memberType) {
        kind = 'membership'; label = 'NEW MEMBER';
        const months = Number(message.months);
        value = membershipPrice(message) || (Number.isFinite(months) && months > 0 ? months + (months === 1 ? ' MONTH' : ' MONTHS') : 'MEMBER');
      } else if (scope === 'youtube_account' && ['superchat', 'supersticker'].includes(type)) {
        kind = 'superchat'; label = type === 'supersticker' ? 'SUPER STICKER' : 'SUPERCHAT'; value = amount(message, true);
      } else if ((!scope || scope === 'streamlabs') && type === 'donation') {
        kind = 'donation'; label = 'DONATION'; value = amount(message, false);
      } else return;
      const stamp = message.createdAt || message.publishedAt || message.created_at || '';
      const unique = message._id || (event.event_id ? event.event_id + ':' + index : [scope, type, message.id || name, stamp, value, index].join(':'));
      const payment = { amount: Number(message.amountMicros ?? message.amount) / (kind === 'superchat' || message.amountMicros != null ? 1000000 : 1), currency: text(message.currency, 3).toUpperCase() };
      const details = kind === 'superchat' ? { message: text(message.message || message.userComment || message.comment, 1000), tier: Number(message.tier || message.superChatDetails?.tier) || null, color: text(message.backgroundColor || message.background_color || message.color, 20), ...payment, currency: payment.currency || 'USD' } : kind === 'donation' ? payment : {};
      const profile = gift && type !== 'membershipgift' ? { profileImageUrl: message.gifter_profile_image_url || message.gifterProfileImageUrl, channelId: message.gifter_channel_id || message.gifterChannelId } : message;
      const avatarUrl = text(profile.profileImageUrl || profile.profile_image_url || profile.avatarUrl || profile.avatar || profile.picture || profile.authorDetails?.profileImageUrl, 1200);
      const channelId = text(profile.channelId || profile.channel_id || (/^UC[\w-]{22}$/.test(profile.id || '') ? profile.id : '') || (String(profile.channelUrl || '').match(/channel\/(UC[\w-]{22})/) || [])[1], 40);
      const member = kind === 'membership' ? { memberName: text(message.display_name || message.displayName || message.name || name,40), memberAvatarUrl: text(message.profileImageUrl || message.profile_image_url || message.avatarUrl,1200), memberChannelId: text(message.channelId || message.channel_id || (/^UC[\w-]{22}$/.test(message.id||'')?message.id:''),40), giftBatch: type === 'membershipgift', giftCount: membershipGiftCount } : {};
      const counterEligible = (kind === 'membership' || payment.currency === 'USD') && Boolean(message.id || message._id || event.event_id || stamp)
        && ![event, message].some(x => x.isTest || x.isPreview || x.test === true || x.repeat || x.isReplay || x.replay === true);
      result.push({ counterEligible, ...member, avatarUrl, channelId, ...details, kind, label, name, value, eventId: text(unique, 220), createdAt: stamp || (clock ? clock() : Date.now()) });
    });
    return result;
  }
  function createReceiver(send) {
    let pending = Promise.resolve();
    return function(payload) {
      const next = pending.catch(function() {}).then(function() { return send(payload); });
      pending = next;
      return next;
    };
  }
  return { items, createReceiver };
});
