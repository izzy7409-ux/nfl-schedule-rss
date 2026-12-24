const http = require('http');

const PORT = process.env.PORT || 3000;
const SEASON = 2026;
const WEEK1_START = Date.UTC(2026, 8, 9);

function esc(s='') {
  return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
}

function etDayNumber(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const get = t => Number(parts.find(p => p.type === t)?.value);
  return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / 86400000);
}

function currentWeek() {
  const start = Math.floor(WEEK1_START / 86400000);
  const diff = etDayNumber() - start;
  return Math.max(1, Math.min(18, Math.floor(diff / 7) + 1));
}

function team(comp, side) {
  const c = (comp.competitors || []).find(x => x.homeAway === side) || {};
  return {
    name: c.team?.displayName || c.team?.shortDisplayName || side.toUpperCase(),
    score: c.score ?? '0'
  };
}

function networks(comp) {
  const out = [];
  for (const b of comp.broadcasts || []) for (const n of b.names || []) out.push(n);
  for (const g of comp.geoBroadcasts || []) {
    const n = g.media?.shortName || g.media?.name;
    if (n) out.push(n);
  }
  return [...new Set(out)].join(' / ');
}

function kickoff(iso) {
  const d = new Date(iso);
  const tz = { timeZone: 'America/New_York' };
  const day = new Intl.DateTimeFormat('en-US', {...tz, weekday:'short'}).format(d).toUpperCase();
  const mon = new Intl.DateTimeFormat('en-US', {...tz, month:'short'}).format(d).toUpperCase();
  const date = new Intl.DateTimeFormat('en-US', {...tz, day:'numeric'}).format(d);
  const time = new Intl.DateTimeFormat('en-US', {...tz, hour:'numeric', minute:'2-digit', hour12:true}).format(d);
  return {day, mon, date, time};
}

function gameText(event) {
  const comp = event.competitions?.[0] || {};
  const away = team(comp, 'away');
  const home = team(comp, 'home');
  const status = comp.status || event.status || {};
  const state = status.type?.state || 'pre';
  const net = networks(comp);
  const netSuffix = net ? ` | ${net}` : '';

  if (state === 'in') {
    let phase = status.type?.shortDetail || '';
    const period = Number(status.period || 0);
    const clock = status.displayClock || '';
    if ((period === 2 && clock === '0:00') || /halftime/i.test(phase)) phase = 'HALFTIME';
    else if (!phase) phase = period ? `Q${period}${clock ? ` ${clock}` : ''}` : 'LIVE';
    return {
      state,
      key: `live-${away.score}-${home.score}-${period}-${clock || phase}`,
      title: `LIVE | ${away.name} ${away.score} - ${home.name} ${home.score} | ${phase}${netSuffix}`,
      description: `${away.name} ${away.score}, ${home.name} ${home.score}. ${phase}.`
    };
  }

  if (state === 'post') {
    const detail = /final/i.test(status.type?.shortDetail || '') ? String(status.type.shortDetail).toUpperCase() : 'FINAL';
    return {
      state,
      key: `final-${away.score}-${home.score}`,
      title: `${detail} | ${away.name} ${away.score} - ${home.name} ${home.score}`,
      description: `Final: ${away.name} ${away.score}, ${home.name} ${home.score}.`
    };
  }

  const k = kickoff(event.date);
  if (state === 'unknown') return {state,key:'awaiting-score',title:`SCORE UPDATE PENDING | ${away.name} at ${home.name}${netSuffix}`,description:'Current score is not available from the provider.'};
  return {
    state,
    key: `pregame-${event.date}`,
    title: `${k.day} ${k.mon} ${k.date} | ${away.name} at ${home.name} | ${k.time} ET${netSuffix}`,
    description: `${away.name} at ${home.name}. Kickoff ${k.time} ET.${net ? ` TV: ${net}.` : ''}`
  };
}

function buildFeed(events, week, cachedAt = null) {
  const buildDate = new Date(cachedAt || Date.now()).toUTCString();
  const items = [...events].sort((a,b) => new Date(a.date) - new Date(b.date)).map(event => {
    const text = gameText(event);
    if (cachedAt && text.state !== 'post') text.title = `LAST UPDATE ${new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hour:'numeric', minute:'2-digit'}).format(cachedAt)} ET | ${text.title}`;
    const link = event.links?.find(l => l.href)?.href || `https://www.espn.com/nfl/game/_/gameId/${event.id || ''}`;
    const eventId = event.id || 'unknown';
    return `    <item>\n      <title>${esc(text.title)}</title>\n      <link>${esc(link)}</link>\n      <description>${esc(text.description)}</description>\n      <pubDate>${buildDate}</pubDate>\n      <guid isPermaLink="false">nfl-${esc(eventId)}-${esc(text.key)}</guid>\n    </item>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>2026 NFL Week ${week} Live Schedule &amp; Scores</title>\n    <link>https://www.nfl.com/schedules/</link>\n    <description>${cachedAt ? 'Score provider temporarily unavailable. Last successful update: '+new Date(cachedAt).toISOString() : 'Live NFL schedule, scores and final results for EVMux. Source: CBS Sports.'}</description>\n    <language>en-us</language>\n    <pubDate>${buildDate}</pubDate>\n    <lastBuildDate>${buildDate}</lastBuildDate>\n    <generator>Purple Reign NFL Live RSS</generator>\n    <ttl>1</ttl>\n${items}\n  </channel>\n</rss>\n`;
}

// CBS Sports is the primary live-score source. ESPN's old endpoint returns 403.
// Cache successful snapshots briefly; use a clearly marked stale snapshot during temporary failures.
const CBS = 'https://www.cbssports.com';
const ID = /^NFL_(\d{8})_([A-Z]{2,3})@([A-Z]{2,3})$/;
const TEAM_ALIASES = {JAC:'JAX', WSH:'WAS', LA:'LAR'};
function canonicalTeam(abbr) { return TEAM_ALIASES[abbr] || abbr; }
function readObject(s, start) {
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (--depth === 0) return JSON.parse(s.slice(start, i + 1));
    }
  }
  throw new Error('Incomplete CBS scoreboard object');
}
function parseCbsWeek(html, week) {
  let wire = '';
  for (const m of html.matchAll(/<script>self\.__next_f\.push\((.*?)\)<\/script>/gs)) {
    try { const part = JSON.parse(m[1]); if (part[0] === 1 && typeof part[1] === 'string') wire += part[1]; } catch {}
  }
  const games = new Map();
  const firstDay = Math.floor(WEEK1_START / 86400000) + (week - 1) * 7;
  for (const m of wire.matchAll(/\{"id":"\d+","abbrev":"NFL_/g)) {
    try {
      const g = readObject(wire, m.index), id = ID.exec(g.abbrev);
      if (!id || g.away?.abbrev !== id[2] || g.home?.abbrev !== id[3] || !Number.isFinite(Date.parse(g.scheduledTime))) continue;
      const day = etDayNumber(new Date(g.scheduledTime));
      if (day < firstDay || day >= firstDay + 7) continue;
      if (!g.away.location || !g.away.nickname || !g.home.location || !g.home.nickname) continue;
      games.set(g.abbrev,g);
    } catch {}
  }
  // A late-season week must contain the complete 16-game slate. Earlier bye weeks may contain fewer.
  if (games.size < (week >= 15 ? 16 : 10) || games.size > 16) throw new Error('Incomplete CBS Week ' + week + ' scoreboard (' + games.size + ' games)');
  const clubs = [...games.values()].flatMap(g => [canonicalTeam(g.away.abbrev),canonicalTeam(g.home.abbrev)]);
  if (new Set(clubs).size !== clubs.length) throw new Error('CBS returned duplicate teams');
  return [...games.values()];
}
function scoreOrNull(v) {
  return v != null && /^\d+$/.test(String(v)) ? String(v) : null;
}
function cbsEvent(g) {
  const s = g.status || {}, kind = String(s.kind || '').toLowerCase().replace(/[^a-z]/g,'');
  const pre = ['scheduled','pregame','preview','notstarted','pre'].includes(kind);
  const post = ['final','complete','completed','post','finalot','finalovertime','gameover'].includes(kind);
  const live = ['inprogress','in','live','halftime','endofquarter','inplay','overtime','delayedinprogress'].includes(kind);
  const period = Number(s.period?.number ?? s.period ?? s.quarter?.number ?? s.quarter ?? 0) || 0;
  const clock = [s.timeRemaining,s.clock,s.displayClock].find(v => typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v)) || '';
  const away = scoreOrNull(g.away.score), home = scoreOrNull(g.home.score);
  const state = post && away !== null && home !== null ? 'post' :
    live && away !== null && home !== null ? 'in' : pre && Date.now() < Date.parse(g.scheduledTime)+5*60000 ? 'pre' : 'unknown';
  const detail = state === 'post' ? (s.overtime || s.overtimePeriods > 0 || kind.includes('ot') ? 'FINAL/OT' : 'FINAL') :
    state === 'in' ? (/halftime/i.test(kind) || /halftime/i.test(s.label || '') ? 'HALFTIME' :
    [period > 4 ? 'OT' : period ? 'Q'+period : 'LIVE', clock].filter(Boolean).join(' ')) : '';
  const competitor = (club,side,score) => ({homeAway:side,team:{displayName:club.location+' '+club.nickname},score});
  return {id:g.abbrev,date:g.scheduledTime,links:[{href:CBS+'/nfl/gametracker/'+g.abbrev+'/'}],
    competitions:[{competitors:[competitor(g.away,'away',away),competitor(g.home,'home',home)],
      broadcasts:g.broadcast?.name ? [{names:[g.broadcast.name]}] : [],
      status:{type:{state,shortDetail:detail},period,displayClock:clock}}]};
}
const freshMs = 15000, retryMs = 15000, maxStaleMs = 30 * 60000;
let snapshot, pending, triedAt = 0, lastError = '';
async function loadFeed() {
  const week = currentWeek(), now = Date.now();
  if (snapshot?.week === week && now - snapshot.at < freshMs) return buildFeed(snapshot.events,week);
  if (pending) return pending;
  if (now - triedAt < retryMs && lastError) {
    if (snapshot?.week === week && now-snapshot.at <= maxStaleMs) return buildFeed(snapshot.events,week,snapshot.at);
    throw new Error(lastError);
  }
  triedAt = now;
  pending = (async () => {
    try {
      const response = await fetch(CBS+'/nfl/scoreboard/'+SEASON+'/regular/'+week+'/', {
        headers:{Accept:'text/html'},redirect:'error',signal:AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error('CBS Sports HTTP '+response.status);
      const html = await response.text();
      if (html.length > 6000000) throw new Error('CBS scoreboard response too large');
      const events = parseCbsWeek(html,week).map(cbsEvent);
      snapshot = {week,events,at:Date.now()};
      lastError = '';
      return buildFeed(events,week);
    } catch (err) {
      lastError = err.message || 'Feed unavailable';
      console.warn('NFL RSS source:',lastError);
      if (snapshot?.week === week && Date.now()-snapshot.at <= maxStaleMs) return buildFeed(snapshot.events,week,snapshot.at);
      throw err;
    }
  })();
  try { return await pending; } finally { pending = null; }
}

const server = http.createServer(async (req, res) => {
  const route = new URL(req.url,'http://localhost').pathname;
  if (route === '/' || route === '/health') {
    res.writeHead(200, {
      'Content-Type':'text/plain; charset=utf-8',
      'Cache-Control':'no-store'
    });
    res.end('NFL RSS service is running');
    return;
  }

  if (route === '/feed.xml' || route === '/rss' || route === '/feed') {
    try {
      const xml = await loadFeed();
      res.writeHead(200, {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(xml);
    } catch (err) {
      res.writeHead(503, {
        'Content-Type':'application/rss+xml; charset=utf-8',
        'Cache-Control':'no-store'
      });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>NFL Live Feed</title><link>https://www.nfl.com/schedules/</link><description>${esc(err.message || 'Feed unavailable')}</description></channel></rss>`);
    }
    return;
  }

  res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'});
  res.end('Not found');
});

if (require.main === module) server.listen(PORT, '0.0.0.0', () => {
  console.log(`NFL RSS service listening on port ${PORT}`);
});

module.exports = {parseCbsWeek,cbsEvent,buildFeed,gameText,currentWeek,server,loadFeed};
