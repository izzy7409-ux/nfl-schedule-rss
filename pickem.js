const fs = require('fs');
const path = require('path');
const {sharedSchedule} = require('./pick-tracker-schedule');

const PICKEM_HTML = fs.readFileSync(path.join(__dirname, 'pickem.html'), 'utf8');
const CONTROL_HTML = fs.readFileSync(path.join(__dirname, 'pickem-control.html'), 'utf8');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ESPN_SUMMARY = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary';
const SEASON = 2026;
const getSchedule = sharedSchedule(SEASON, process.env.PICK_TRACKER_DATA_DIR || '/data');
const WEEK1_START = Date.UTC(2026, 8, 9);
const CONTROL_SECRET = process.env.PICKEM_CONTROL_SECRET || process.env.CONFIDENCE_CONTROL_SECRET || '';
const REFRESH_MS = 10 * 60 * 1000;
const WEATHER_CACHE_MS = 30 * 60 * 1000;
let refreshTask;
const ODDS_CACHE_MS = 10 * 60 * 1000;

const clients = new Set();
const weatherCache = new Map();
const oddsCache = new Map();
const state = {
  seasonType: 2,
  week: 1,
  weekLabel: 'Week 1',
  games: [],
  selectedIndex: 0,
  updatedAt: '',
  lastError: '',
  refreshing: false,
};

// Approximate stadium coordinates, sufficient for a small game-day forecast.
const STADIUMS = {
  ARI:[33.5276,-112.2626], ATL:[33.7554,-84.4008], BAL:[39.2780,-76.6227], BUF:[42.7738,-78.7868],
  CAR:[35.2258,-80.8528], CHI:[41.8623,-87.6167], CIN:[39.0955,-84.5161], CLE:[41.5061,-81.6995],
  DAL:[32.7473,-97.0945], DEN:[39.7439,-105.0201], DET:[42.3400,-83.0456], GB:[44.5013,-88.0622],
  HOU:[29.6847,-95.4107], IND:[39.7601,-86.1639], JAX:[30.3239,-81.6373], KC:[39.0489,-94.4839],
  LV:[36.0908,-115.1830], LAC:[33.9535,-118.3392], LAR:[33.9535,-118.3392], MIA:[25.9580,-80.2389],
  MIN:[44.9736,-93.2575], NE:[42.0909,-71.2643], NO:[29.9511,-90.0812], NYG:[40.8135,-74.0745],
  NYJ:[40.8135,-74.0745], PHI:[39.9008,-75.1675], PIT:[40.4468,-80.0158], SEA:[47.5952,-122.3316],
  SF:[37.4030,-121.9700], TB:[27.9759,-82.5033], TEN:[36.1665,-86.7713], WAS:[38.9076,-76.8645], WSH:[38.9076,-76.8645]
};

function json(res, code, obj, extra = {}) {
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...extra });
  res.end(JSON.stringify(obj));
}
function html(res, code, body) {
  res.writeHead(code, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(body);
}
function authorized(url, req) {
  if (!CONTROL_SECRET) return true;
  return (url.searchParams.get('key') || '') === CONTROL_SECRET || String(req.headers['x-control-key'] || '') === CONTROL_SECRET;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 100000) reject(new Error('Body too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
async function fetchJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent':'Mozilla/5.0 (Purple Reign Pickem/1.0)', 'Accept':'application/json' }, signal:AbortSignal.timeout(5000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0,180)}`);
  return JSON.parse(text);
}
function etDayNumber(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(date);
  const g = t => Number(parts.find(p => p.type === t)?.value);
  return Math.floor(Date.UTC(g('year'), g('month') - 1, g('day')) / 86400000);
}
function regularWeek() {
  const diff = etDayNumber() - Math.floor(WEEK1_START / 86400000);
  return Math.floor(diff / 7) + 1;
}
function teamLogo(abbr) { return `https://a.espncdn.com/i/teamlogos/nfl/500/${String(abbr || '').toLowerCase()}.png`; }
function normalizeTeam(c = {}) {
  const t = c.team || {};
  const abbr = String(t.abbreviation || '').toUpperCase();
  return {
    id: String(t.id || c.id || ''),
    abbr,
    name: t.shortDisplayName || t.name || abbr,
    fullName: t.displayName || t.shortDisplayName || abbr,
    logo: t.logos?.[0]?.href || t.logo || teamLogo(abbr),
    record: c.records?.[0]?.summary || c.record?.[0]?.summary || '',
    score: c.score ?? '0',
    homeAway: c.homeAway || ''
  };
}
function networks(comp = {}) {
  const out = [];
  for (const b of comp.broadcasts || []) for (const n of b.names || []) out.push(n);
  for (const g of comp.geoBroadcasts || []) {
    const n = g.media?.shortName || g.media?.name;
    if (n) out.push(n);
  }
  return [...new Set(out)].join(' / ');
}
function kickoffParts(iso) {
  const d = new Date(iso);
  const opts = { timeZone:'America/New_York' };
  return {
    day: new Intl.DateTimeFormat('en-US',{...opts,weekday:'short'}).format(d).toUpperCase(),
    date: new Intl.DateTimeFormat('en-US',{...opts,month:'short',day:'numeric'}).format(d),
    time: new Intl.DateTimeFormat('en-US',{...opts,hour:'numeric',minute:'2-digit',hour12:true}).format(d),
  };
}
function spreadInfo(comp = {}) {
  const odds = Array.isArray(comp.odds) ? comp.odds : [];
  const pick = odds.find(o => o?.details) || odds[0] || {};
  const details = String(pick.details || '').trim();
  return {
    text: details || 'Line pending',
    provider: pick.provider?.name || pick.provider?.displayName || '',
    overUnder: pick.overUnder ?? null,
  };
}
function normalizeOddsCandidate(o = {}, game = null) {
  const details = String(o.details || o.summary || o.displayValue || '').trim();
  const provider = o.provider?.name || o.provider?.displayName || o.provider?.shortName || '';
  const overUnder = o.overUnder ?? o.total ?? null;
  if (details) return { text: details, provider, overUnder };

  const rawSpread = Number(o.spread);
  if (Number.isFinite(rawSpread) && rawSpread !== 0 && game) {
    const homeFav = o.homeTeamOdds?.favorite === true || o.homeTeamOdds?.favorite === 'true';
    const awayFav = o.awayTeamOdds?.favorite === true || o.awayTeamOdds?.favorite === 'true';
    const fav = homeFav ? game.home?.abbr : awayFav ? game.away?.abbr : '';
    if (fav) return { text: `${fav} -${Math.abs(rawSpread)}`, provider, overUnder };
  }
  if (Number.isFinite(rawSpread) && rawSpread === 0) return { text:'PK', provider, overUnder };
  return { text:'Line pending', provider, overUnder };
}
function summaryOdds(summary = {}, game = null) {
  const candidates = [];
  const add = x => {
    if (Array.isArray(x)) candidates.push(...x);
    else if (x && typeof x === 'object') candidates.push(x);
  };
  add(summary.pickcenter);
  add(summary.odds);
  add(summary.header?.competitions?.[0]?.odds);
  add(summary.gameInfo?.odds);
  add(summary.gameInfo?.pickcenter);
  for (const o of candidates) {
    const out = normalizeOddsCandidate(o, game);
    if (out.text !== 'Line pending') return out;
  }
  const first = candidates[0];
  return first ? normalizeOddsCandidate(first, game) : null;
}
async function fetchSpread(game) {
  if (!game?.id) return game?.spread || { text:'Line pending', provider:'', overUnder:null };
  if (game.spread?.text && game.spread.text !== 'Line pending') return game.spread;
  const cached = oddsCache.get(game.id);
  if (cached && Date.now() - cached.at < ODDS_CACHE_MS) return cached.value;
  try {
    const summary = await fetchJson(`${ESPN_SUMMARY}?event=${encodeURIComponent(game.id)}`);
    const found = summaryOdds(summary, game) || game.spread || { text:'Line pending', provider:'', overUnder:null };
    oddsCache.set(game.id, { value:found, at:Date.now() });
    return found;
  } catch {
    return game.spread || { text:'Line pending', provider:'', overUnder:null };
  }
}
async function ensureSpread(index = state.selectedIndex) {
  const game = state.games[index];
  if (!game || game.source === 'nflverse' || (game.spread?.text && game.spread.text !== 'Line pending')) return;
  const spread = await fetchSpread(game);
  if (spread && JSON.stringify(spread) !== JSON.stringify(game.spread)) {
    game.spread = spread;
    broadcast();
  }
}

function weatherFromEspn(comp = {}, event = {}) {
  const w = comp.weather || event.weather || {};
  const display = String(w.displayValue || '').trim();
  const temp = Number.isFinite(Number(w.temperature)) ? `${Math.round(Number(w.temperature))}°` : '';
  const wind = Number.isFinite(Number(w.windSpeed)) ? `Wind ${Math.round(Number(w.windSpeed))} mph` : '';
  const text = [temp, display && !display.includes(temp) ? display : '', wind].filter(Boolean).join(' · ');
  return text || '';
}
function weatherCode(code) {
  code = Number(code);
  if (code === 0) return 'Clear';
  if ([1,2].includes(code)) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if ([45,48].includes(code)) return 'Fog';
  if ([51,53,55,56,57].includes(code)) return 'Drizzle';
  if ([61,63,65,66,67,80,81,82].includes(code)) return 'Rain';
  if ([71,73,75,77,85,86].includes(code)) return 'Snow';
  if ([95,96,99].includes(code)) return 'Storms';
  return 'Forecast';
}
function buildGame(event = {}) {
  const comp = event.competitions?.[0] || {};
  const away = normalizeTeam((comp.competitors || []).find(c => c.homeAway === 'away') || {});
  const home = normalizeTeam((comp.competitors || []).find(c => c.homeAway === 'home') || {});
  const venue = comp.venue || {};
  const indoor = venue.indoor === true;
  const status = comp.status || event.status || {};
  const odds = spreadInfo(comp);
  const kp = kickoffParts(event.date || comp.date);
  const espnWeather = weatherFromEspn(comp, event);
  let statusText = status.type?.shortDetail || status.type?.description || '';
  const phase = status.type?.state || 'pre';
  if (phase === 'pre') statusText = `${kp.day} · ${kp.time} ET`;
  const city = [venue.address?.city, venue.address?.state].filter(Boolean).join(', ');
  return {
    id: String(event.id || comp.id || ''),
    date: event.date || comp.date || '',
    kickoff: kp,
    phase,
    statusText,
    away,
    home,
    network: networks(comp),
    venue: venue.fullName || '',
    city,
    indoor,
    spread: odds,
    weather: indoor ? 'Indoors' : (espnWeather || 'Forecast pending'),
    weatherSource: indoor ? 'venue' : (espnWeather ? 'ESPN' : ''),
  };
}
const TEAM_NAMES = {
  ARI:'Arizona Cardinals', ATL:'Atlanta Falcons', BAL:'Baltimore Ravens', BUF:'Buffalo Bills',
  CAR:'Carolina Panthers', CHI:'Chicago Bears', CIN:'Cincinnati Bengals', CLE:'Cleveland Browns',
  DAL:'Dallas Cowboys', DEN:'Denver Broncos', DET:'Detroit Lions', GB:'Green Bay Packers',
  HOU:'Houston Texans', IND:'Indianapolis Colts', JAX:'Jacksonville Jaguars', KC:'Kansas City Chiefs',
  LV:'Las Vegas Raiders', LAC:'Los Angeles Chargers', LAR:'Los Angeles Rams', MIA:'Miami Dolphins',
  MIN:'Minnesota Vikings', NE:'New England Patriots', NO:'New Orleans Saints', NYG:'New York Giants',
  NYJ:'New York Jets', PHI:'Philadelphia Eagles', PIT:'Pittsburgh Steelers', SEA:'Seattle Seahawks',
  SF:'San Francisco 49ers', TB:'Tampa Bay Buccaneers', TEN:'Tennessee Titans', WSH:'Washington Commanders'
};
function scheduleGame(row, results) {
  const final = Number.isInteger(row.awayScore) && Number.isInteger(row.homeScore);
  const team = (abbr, side) => {
    const record = results[abbr];
    const fullName = TEAM_NAMES[abbr] || abbr;
    return {abbr, fullName, name:fullName.split(' ').at(-1),
      logo:teamLogo(abbr),
      record:record ? record.slice(0, record[2] ? 3 : 2).join('-') : '',
      score:final ? row[side+'Score'] : '', homeAway:side};
  };
  const indoor = ['dome','closed'].includes(row.roof);
  const measured = [Number.isFinite(row.temp) ? row.temp+'°' : '',
                    Number.isFinite(row.wind) ? row.wind+' mph wind' : ''].filter(Boolean).join(' · ');
  const kickoff = kickoffParts(row.date);
  if (row.kickoffTbd) kickoff.time = 'TBD';
  return {id:row.id, date:row.date, kickoff, phase:final ? 'post' : 'pre', statusText:final ? 'FINAL' : '',
    away:team(row.away,'away'), home:team(row.home,'home'), network:'', venue:row.venue || '',
    city:'', indoor, noLocalForecast:row.neutral || row.kickoffTbd,
    spread:{text:Number.isFinite(row.spreadLine) ?
      (row.spreadLine === 0 ? 'PK' : (row.spreadLine > 0 ? row.home : row.away)+' -'+Math.abs(row.spreadLine)) :
      'Line pending', overUnder:row.totalLine ?? null, provider:Number.isFinite(row.spreadLine) ? 'nflverse' : ''},
    weather:indoor ? 'Indoors' : (measured || (final ? 'Weather unavailable' : 'Forecast pending')),
    weatherSource:indoor ? 'venue' : (measured ? 'nflverse' : ''), source:'nflverse'};
}
function buildRegularSlate(allGames, week) {
  const rows = allGames[week] || [];
  const results = {};
  for (const [w, games] of Object.entries(allGames)) {
    if (Number(w) >= week) continue;
    for (const g of games) {
      if (!Number.isInteger(g.awayScore) || !Number.isInteger(g.homeScore)) continue;
      const away = (results[g.away] ||= [0,0,0]);
      const home = (results[g.home] ||= [0,0,0]);
      if (g.awayScore === g.homeScore) { away[2]++; home[2]++; }
      else if (g.awayScore > g.homeScore) { away[0]++; home[1]++; }
      else { away[1]++; home[0]++; }
    }
  }
  return rows.map(row => scheduleGame(row, results));
}
async function fetchSlate(force) {
  const week = regularWeek();
  if (week >= 1 && week <= 18) {
    const {games:seasonGames, error} = await getSchedule(force);
    const games = buildRegularSlate(seasonGames, week);
    if (!games.length) throw new Error('NFL schedule temporarily unavailable. Try refreshing in a moment.');
    return {seasonType:2, week, weekLabel:`Week ${week}`, games,
      warning:error ? 'Schedule delayed. Showing the last available games.' : ''};
  }
  const data = await fetchJson(`${ESPN}?limit=100`);
  const seasonType = Number(data.season?.type || 3);
  const outWeek = Number(data.week?.number || 1);
  const games = (Array.isArray(data.events) ? data.events : []).map(buildGame)
    .filter(g => g.away.abbr && g.home.abbr).sort((a,b) => new Date(a.date) - new Date(b.date));
  if (!games.length) throw new Error('No NFL games found for the active week');
  return {seasonType, week:outWeek, weekLabel:seasonType === 2 ? `Week ${outWeek}` : `Playoffs · Week ${outWeek}`, games};
}
async function fetchWeather(game) {
  if (!game || game.indoor) return game?.weather || 'Indoors';
  const cache = weatherCache.get(game.id);
  if (cache && Date.now() - cache.at < WEATHER_CACHE_MS) return cache.text;
  const coord = STADIUMS[game.home.abbr];
  if (!coord || !game.date) return game.weather || 'Forecast pending';
  const kickoff = new Date(game.date).getTime();
  if (!Number.isFinite(kickoff) || kickoff < Date.now() - 6 * 3600000 || kickoff - Date.now() > 16 * 86400000) return 'Forecast pending';
  try {
    const [lat, lon] = coord;
    const q = new URLSearchParams({
      latitude:String(lat), longitude:String(lon),
      hourly:'temperature_2m,precipitation_probability,weather_code,wind_speed_10m',
      temperature_unit:'fahrenheit', wind_speed_unit:'mph', timezone:'UTC', forecast_days:'16'
    });
    const d = await fetchJson(`https://api.open-meteo.com/v1/forecast?${q}`);
    const times = d.hourly?.time || [];
    if (!times.length) return 'Forecast pending';
    let idx = 0, best = Infinity;
    for (let i=0;i<times.length;i++) {
      const diff = Math.abs(new Date(`${times[i]}Z`).getTime() - kickoff);
      if (diff < best) { best = diff; idx = i; }
    }
    const temp = Math.round(Number(d.hourly.temperature_2m?.[idx]));
    const rain = Math.round(Number(d.hourly.precipitation_probability?.[idx]));
    const wind = Math.round(Number(d.hourly.wind_speed_10m?.[idx]));
    const condition = weatherCode(d.hourly.weather_code?.[idx]);
    const parts = [];
    if (Number.isFinite(temp)) parts.push(`${temp}°`);
    parts.push(condition);
    if (Number.isFinite(rain)) parts.push(`${rain}% rain`);
    if (Number.isFinite(wind) && wind >= 5) parts.push(`${wind} mph wind`);
    const text = parts.join(' · ') || 'Forecast pending';
    weatherCache.set(game.id, { text, at:Date.now() });
    return text;
  } catch {
    return game.weather || 'Forecast pending';
  }
}
async function ensureWeather(index = state.selectedIndex) {
  const game = state.games[index];
  if (!game || game.indoor || game.noLocalForecast || game.phase !== 'pre' || game.weatherSource === 'ESPN' || game.weatherSource === 'nflverse') return;
  const text = await fetchWeather(game);
  if (text && game.weather !== text) {
    game.weather = text;
    game.weatherSource = text === 'Forecast pending' ? '' : 'forecast';
    broadcast();
  }
}
async function warmDetails() {
  for (let i=0;i<state.games.length;i++) {
    if (i === state.selectedIndex) continue;
    await Promise.all([ensureWeather(i), ensureSpread(i)]);
  }
}
async function refreshSlate(force = false) {
  if (refreshTask) return refreshTask;
  if (!force && state.updatedAt && Date.now() - new Date(state.updatedAt).getTime() < REFRESH_MS) return;
  state.refreshing = true;
  refreshTask = (async () => {
    try {
      const next = await fetchSlate(force);
      const oldId = state.games[state.selectedIndex]?.id || '';
      const old = new Map(state.games.map(g => [g.id,g]));
      state.seasonType = next.seasonType;
      state.week = next.week;
      state.weekLabel = next.weekLabel;
      state.games = next.games;
      for (const g of state.games) {
        const prior = old.get(g.id);
        if (g.phase === 'pre' && g.date === prior?.date && prior?.weatherSource === 'forecast' && !g.weatherSource) {
          g.weather = prior.weather;
          g.weatherSource = 'forecast';
        }
      }
      const same = oldId ? state.games.findIndex(g => g.id === oldId) : -1;
      state.selectedIndex = same >= 0 ? same : 0;
      state.updatedAt = new Date().toISOString();
      state.lastError = next.warning || '';
      enrichSelected();
      warmDetails().catch(()=>{});
    } catch {
      state.lastError = state.games.length ? 'NFL schedule delayed. Showing the last available games.' :
        'NFL schedule temporarily unavailable. Try Refresh This Week.';
    } finally {
      state.refreshing = false;
      broadcast();
    }
  })();
  try { await refreshTask; } finally { refreshTask = undefined; }
}
function enrichSelected() {
  Promise.all([ensureWeather(state.selectedIndex),ensureSpread(state.selectedIndex)]).catch(()=>{});
}
function liteGame(g, i) {
  return { id:g.id, index:i, away:g.away.abbr, home:g.home.abbr, kickoff:g.kickoff, date:g.date, spread:g.spread?.text || 'Line pending', weather:g.weather || 'Forecast pending', network:g.network || '' };
}
function publicState() {
  const game = state.games[state.selectedIndex] || null;
  return {
    seasonType: state.seasonType,
    week: state.week,
    weekLabel: state.weekLabel,
    selectedIndex: state.selectedIndex,
    totalGames: state.games.length,
    game,
    games: state.games.map(liteGame),
    updatedAt: state.updatedAt,
    lastError: state.lastError,
    refreshing: state.refreshing,
  };
}
function broadcast() {
  const payload = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const res of clients) { try { res.write(payload); } catch { clients.delete(res); } }
}
async function selectIndex(index) {
  if (!state.games.length) await refreshSlate(true);
  if (!state.games.length) throw new Error(state.lastError || 'NFL games are not available yet.');
  const n = state.games.length;
  if (!Number.isInteger(index)) throw new Error('Choose a valid game.');
  state.selectedIndex = ((index % n) + n) % n;
  broadcast();
  enrichSelected();
}
async function action(body = {}) {
  const a = body.action;
  if (a === 'next') { await selectIndex(state.selectedIndex + 1); return; }
  if (a === 'prev') { await selectIndex(state.selectedIndex - 1); return; }
  if (a === 'first') { await selectIndex(0); return; }
  if (a === 'last') { await selectIndex(state.games.length - 1); return; }
  if (a === 'setIndex') { await selectIndex(Number(body.index ?? 0)); return; }
  if (a === 'refresh') { await refreshSlate(true); if (!state.games.length) throw new Error(state.lastError); return; }
  throw new Error('Unknown Pick’em control action');
}
async function handle(req, res, url) {
  if (url.pathname === '/pickem' || url.pathname === '/pick-em') { html(res,200,PICKEM_HTML); return true; }
  if (url.pathname === '/pickem-control') {
    if (!authorized(url,req)) { html(res,403,'<h1>Forbidden</h1>'); return true; }
    html(res,200,CONTROL_HTML); return true;
  }
  if (url.pathname === '/api/pickem-state') {
    await refreshSlate(false);
    json(res,200,publicState(),{'Access-Control-Allow-Origin':'*'}); return true;
  }
  if (url.pathname === '/api/pickem-stream') {
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','Access-Control-Allow-Origin':'*'});
    res.write(`data: ${JSON.stringify(publicState())}\n\n`);
    clients.add(res); req.on('close',()=>clients.delete(res)); return true;
  }
  if (url.pathname === '/api/pickem-control' && req.method === 'POST') {
    if (!authorized(url,req)) { json(res,403,{error:'Forbidden'}); return true; }
    try { const body=await readBody(req); await action(body); json(res,200,{ok:true,state:publicState()}); }
    catch(e){ json(res,400,{error:e.message||'Pick’em control failed',state:publicState()}); }
    return true;
  }
  return false;
}

refreshSlate(true).catch(()=>{});
setInterval(()=>refreshSlate(true).catch(()=>{}), REFRESH_MS).unref?.();

module.exports = { handle, buildRegularSlate };
