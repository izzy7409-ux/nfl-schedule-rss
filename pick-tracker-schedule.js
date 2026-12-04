'use strict';

const fs = require('node:fs');
const path = require('node:path');
const SOURCE = 'https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv';
const FRESH_MS = 2 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const teamAliases = { LA: 'LAR', WAS: 'WSH' };
const easternOffset = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', timeZoneName:'longOffset'});
const TEAM_CODE = /^[A-Z]{2,3}$/;
const shared = new Map();
function scheduleNumber(value) {
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
}

function csvRows(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i+1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && !field) quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') {
      row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (quoted) throw new Error('Incomplete CSV');
  if (row.length || field) rows.push([...row, field.replace(/\r$/, '')]);
  return rows;
}
function toUtc(day, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid game date');
  // Late-season games can have TBD times. Keep the listed date, but leave kickoff unset.
  if (!time || time === 'NA') return {date: new Date(day + 'T12:00:00Z').toISOString(), kickoffTbd:true};
  if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('Invalid kickoff time');
  const local = new Date(day + 'T' + time + ':00Z');
  const offset = easternOffset.formatToParts(local).find(p => p.type === 'timeZoneName').value.slice(3);
  return {date: new Date(day + 'T' + time + ':00' + offset).toISOString(), kickoffTbd:false};
}
function parseSchedule(csv, season) {
  const [header = [], ...rows] = csvRows(csv);
  const names = ['season','game_type','week','espn','gameday','gametime','away_team','home_team','away_score','home_score','stadium','roof','location','spread_line','total_line','temp','wind'];
  const pos = Object.fromEntries(names.map(n => [n,header.indexOf(n)]));
  if (names.slice(0,10).some(n => pos[n] === -1)) throw new Error('NFL schedule is missing required columns');
  const games = {};
  const ids = new Set();
  for (const row of rows) {
    const get = n => row[pos[n]] || '';
    if (get('season') !== String(season) || get('game_type') !== 'REG') continue;
    const week = Number(get('week')), id = get('espn');
    const away = teamAliases[get('away_team')] || get('away_team');
    const home = teamAliases[get('home_team')] || get('home_team');
    if (!Number.isInteger(week) || week < 1 || week > 18 || !/^\d+$/.test(id) ||
        ids.has(id) || !TEAM_CODE.test(away) || !TEAM_CODE.test(home) || away === home) {
      throw new Error('NFL schedule has an invalid game');
    }
    const sa = get('away_score'), sh = get('home_score');
    const final = /^\d+$/.test(sa) && /^\d+$/.test(sh);
    ids.add(id);
    (games[week] ||= []).push({id, ...toUtc(get('gameday'), get('gametime')), away, home,
      awayScore: final ? Number(sa) : null, homeScore: final ? Number(sh) : null,
      venue:get('stadium'), roof:get('roof'), neutral:get('location') === 'Neutral',
      spreadLine:scheduleNumber(get('spread_line')), totalLine:scheduleNumber(get('total_line')),
      temp:scheduleNumber(get('temp')), wind:scheduleNumber(get('wind'))});
  }
  if (ids.size !== 272 || Object.keys(games).length !== 18) throw new Error('NFL schedule is incomplete');
  for (const slate of Object.values(games)) slate.sort((a,b) => a.date.localeCompare(b.date));
  return games;
}
function scheduleCache({season, dataDir, fetchImpl = globalThis.fetch, now = Date.now}) {
  const file = path.join(dataDir, 'prp-nfl-schedule-' + season + '.json');
  let snapshot, error = '', triedAt = -Infinity, pending;
  try {
    const old = JSON.parse(fs.readFileSync(file,'utf8'));
    if (old.season === season && Object.keys(old.games || {}).length === 18 &&
        Object.values(old.games).flat().length === 272) snapshot = old;
  } catch {}
  return async function get(force = false) {
    if (pending) return pending;
    if (snapshot && !error && !force && now() - snapshot.at < FRESH_MS) return {games:snapshot.games,error:''};
    if (now() - triedAt < RETRY_MS) return {games:snapshot?.games || {},error};
    triedAt = now();
    pending = (async () => {
      try {
        const response = await fetchImpl(SOURCE, {signal:AbortSignal.timeout(5500)});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const games = parseSchedule(await response.text(), season);
        // A lagging upstream response must not un-grade already-final games.
        for (const [week, slate] of Object.entries(games)) {
          const old = new Map((snapshot?.games[week] || []).map(g => [g.id,g]));
          for (const g of slate) {
            const prior = old.get(g.id);
            if (g.awayScore === null && prior?.away === g.away && prior?.home === g.home && prior.awayScore !== null) {
              g.awayScore = prior.awayScore; g.homeScore = prior.homeScore;
            }
          }
        }
        snapshot = {season, at:now(), games};
        error = '';
        try {
          fs.mkdirSync(dataDir, {recursive:true});
          fs.writeFileSync(file + '.tmp', JSON.stringify(snapshot));
          fs.renameSync(file + '.tmp', file);
        } catch (e) {
          console.warn('Season pick tracker schedule cache could not be saved:', e.code || 'storage error');
        }
      } catch {
        error = snapshot ? 'NFL schedule delayed. Showing the last saved games and scores.' :
          'NFL schedule temporarily unavailable. Your picks are still saved.';
      }
      return {games:snapshot?.games || {},error};
    })();
    try { return await pending; } finally { pending = undefined; }
  };
}

function sharedSchedule(season, dataDir) {
  const key = path.resolve(dataDir, 'prp-nfl-schedule-' + season + '.json');
  if (!shared.has(key)) shared.set(key, scheduleCache({season, dataDir}));
  return shared.get(key);
}

module.exports = {parseSchedule, scheduleCache, sharedSchedule};
