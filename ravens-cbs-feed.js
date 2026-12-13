'use strict';
const CBS = 'https://www.cbssports.com';
const ID = /^NFL_(\d{8})_([A-Z]{2,3})@([A-Z]{2,3})$/;
const CODES = { JAC: 'JAX', WSH: 'WAS' };
const code = x => CODES[x] || x;
const num = x => (typeof x === 'number' || (typeof x === 'string' && /^\d{1,4}$/.test(x))) && Number.isSafeInteger(Number(x)) && Number(x) >= 0 ? Number(x) : null;
const clean = x => typeof x === 'string' ? x.replace(/[<>]/g, c => c === '<' ? '‹' : '›').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,1200) : '';
const clock = x => typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x.trim()) ? x.trim() : '';
function decode(str) {
  return str.replace(/&(?:#(x[0-9a-f]+|\d+)|(quot|amp|apos|lt|gt|nbsp));/gi, (m,n,k) => {
    if (!n) return ({quot:'"',amp:'&',apos:"'",lt:'<',gt:'>',nbsp:' '})[k.toLowerCase()] || m;
    const c = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1),16) : Number(n);
    return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
  });
}
const htmlText = x => clean(decode(x.replace(/<[^>]*>/g,' ')).replace(/\s+/g,' '));
const stamp = d => new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(d)) + ' ET';
function readObject(s, start) {
  let depth=0, quote=false, esc=false;
  for(let i=start; i<s.length; i++){
    const c=s[i];
    if(quote){ if(esc) esc=false; else if(c==='\\') esc=true; else if(c==='"') quote=false; continue; }
    if(c==='"') quote=true;
    else if(c==='{' || c==='[') depth++;
    else if(c==='}' || c===']') { if(--depth===0) return JSON.parse(s.slice(start,i+1)); }
  }
  throw new Error('Incomplete CBS scoreboard entry');
}
function parseWeek(html, season) {
  let wire='';
  for (const m of html.matchAll(/<script>self\.__next_f\.push\((.*?)\)<\/script>/gs)) {
    try { const part=JSON.parse(m[1]); if(part[0]===1 && typeof part[1]==='string') wire+=part[1]; } catch {}
  }
  const found=new Map();
  for (const m of wire.matchAll(/\{"id":"\d+","abbrev":"NFL_/g)) {
    try {
      const x=readObject(wire,m.index), id=ID.exec(x.abbrev);
      if(id && id[1].startsWith(String(season)) && x.away?.abbrev===id[2] && x.home?.abbrev===id[3] && Number.isFinite(Date.parse(x.scheduledTime))) found.set(x.abbrev,x);
    } catch {}
  }
  if(!found.size) throw new Error('CBS scoreboard did not return recognizable matchups');
  return [...found.values()];
}
function parseDetail(html, requestedId) {
  const m=html.match(/\bvar current_game_scoreboard\s*=\s*JSON\.parse\('([\s\S]*?)'\.replace/);
  if(!m) throw new Error('CBS GameTracker data unavailable');
  const d=JSON.parse(decode(m[1])), id=ID.exec(d.gameAbbr);
  if(!id || d.gameAbbr!==requestedId || d.awayteam?.abbr!==id[2] || d.hometeam?.abbr!==id[3]) throw new Error('CBS GameTracker returned the wrong matchup');
  return d;
}
function stateOf(v) {
  const s=String(v||'').toLowerCase().replace(/[^a-z]/g,'');
  if(['scheduled','pregame','preview','notstarted','pre'].includes(s)) return 'pre';
  if(['inprogress','in','live','halftime','endofquarter','inplay','delayedinprogress','overtime'].includes(s)) return 'in';
  if(['final','complete','completed','post','finalot','finalovertime','gameover'].includes(s)) return 'post';
  return 'unknown';
}
const team = (t, homeAway, score) => {
  const abbr=code(t.abbrev);
  return {id:String(t.id||''),abbr,score,name:clean([t.location,t.nickname].filter(Boolean).join(' ')),short:clean(t.nickname||t.location),record:clean(t.record),homeAway,logo:'https://a.espncdn.com/i/teamlogos/nfl/500/'+abbr.toLowerCase()+'.png'};
};
function gameHeader(g, d, now) {
  const s=d?.game_status||{}, h=g.status||{}, states=[stateOf(h.kind),stateOf(d?.status)];
  const ws=states[0], ds=states[1];
  const useDetail=ds!=='unknown' && !(ws==='post' && ds!=='post') && !(ws==='in' && ds==='pre');
  let state=useDetail?ds:ws;
  const period=state==='in' ? (useDetail && num(s.quarter) || num(h.period?.number ?? h.period ?? h.quarter?.number ?? h.quarter) || 0) : 0;
  const time=state==='in' ? (useDetail && clock(s.time_remaining) || clock(h.timeRemaining ?? h.clock ?? h.displayClock)) : '';
  const halftime=state==='in' && [h.kind,h.label,d?.status,d?.alert].some(x=>typeof x==='string'&&/halftime/i.test(x));
  const homeScore=state==='in'||state==='post' ? (useDetail ? num(s.homescore?.total ?? d.homeTeamScore) ?? num(g.home.score):num(g.home.score)) : null;
  const awayScore=state==='in'||state==='post' ? (useDetail ? num(s.awayscore?.total ?? d.awayTeamScore) ?? num(g.away.score):num(g.away.score)) : null;
  if(state==='pre' && now-Date.parse(g.scheduledTime)>5*60_000) state='unknown';
  return { id:g.id, date:g.scheduledTime, away:team(g.away,'away',awayScore),home:team(g.home,'home',homeScore),state,period,clock:time,
    statusText: state==='post'?'FINAL':halftime?'HALFTIME':state==='in'?[period>4?'OT':period?'Q'+period:'LIVE',time].filter(Boolean).join(' · '):state==='pre'?stamp(g.scheduledTime):'Waiting for a score update',
    network:clean(d?.tv||g.broadcast?.name), stadium:clean(d?.venue?.name||g.venueLocation?.name), detailMatches:useDetail && ds===state };
}
function playRow(p, ravens, opponent) {
  const n=num(p?.quarter), text=clean(p?.description||p?.medium), as=num(p?.away_score), hs=num(p?.home_score);
  return {text,clock:clock(p?.time_remaining),period:n?(n>4?'OT':'Q'+n):'',scoreLine:as!==null&&hs!==null?(ravens.homeAway==='home'?ravens.abbr+' '+hs+' - '+opponent.abbr+' '+as:ravens.abbr+' '+as+' - '+opponent.abbr+' '+hs):''};
}
function htmlPlays(html) {
  const out=[];
  for(const row of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    if(!row[0].includes('play-by-play-result')) continue;
    const cols=[...row[0].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    const desc=htmlText(cols[1]?.[1]?.replace(/<div\b[^>]*class="play-by-play-down-distance"[^>]*>[\s\S]*?<\/div>/i,'')||'');
    const match=desc.match(/^\((\d{1,2}:\d{2})\s*-\s*(\d+)(?:st|nd|rd|th|OT)(?:\s*\([^)]*\))?\)\s*(.+)$/i);
    if(match) out.push({description:match[3],time_remaining:match[1],quarter:Number(match[2])});
  }
  const secs=x=>{const [m,s]=x.split(':').map(Number);return m*60+s;};
  return out.sort((a,b)=>b.quarter-a.quarter||secs(a.time_remaining)-secs(b.time_remaining));
}
function statsFrom(html, home) {
  const labels={total_yards:'Total Yards',passing_yards:'Passing Yards',rushing_yards:'Rushing Yards',first_downs:'First Downs',third_down_efficiency:'3rd Down',turnovers:'Turnovers',time_of_possession:'Time of Possession',penalties:'Penalties'};
  const result=[];
  const names={'Time of Pos':'Time of Possession','1st Downs':'First Downs','3rd Down Conv':'3rd Down','Total Net Yards':'Total Yards','Net Yards Rushing':'Rushing Yards','Net Yards Passing':'Passing Yards','Penalties - Yards':'Penalties','Turnovers':'Turnovers'};
  const table=html.match(/<table class="team-stats">([\s\S]*?)<\/table>/i);
  if(table) for(const row of table[1].matchAll(/<tr class="stat-category">([\s\S]*?)<\/tr>/gi)) {
    const parts=[...row[1].matchAll(/<td>([\s\S]*?)<\/td>/gi)].map(m=>htmlText(m[1]));
    if(parts.length===3 && names[parts[0]] && parts[1] && parts[2]) result.push({label:names[parts[0]],ravens:parts[home?2:1],opponent:parts[home?1:2]});
  }
  for(const m of html.matchAll(/<tr\s+data-category="([a-z_]+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if(!labels[m[1]]||result.some(r=>r.label===labels[m[1]]))continue;
    const sides={};
    for(const v of m[2].matchAll(/<td\b[^>]*class="stat-value (away|home)"[^>]*>([\s\S]*?)<\/td>/gi)) sides[v[1]]=htmlText(v[2]);
    if(sides.home!==undefined&&sides.away!==undefined)result.push({label:labels[m[1]],ravens:sides[home?'home':'away'],opponent:sides[home?'away':'home']});
  }
  return result;
}
function leadersFrom(html, home) {
  const side=home?'home':'away', start=html.indexOf('id="player-stats-'+side+'"');
  if(start<0) return [];
  const other=html.indexOf('id="player-stats-'+(home?'away':'home')+'"',start+1);
  const block=html.slice(start,other<0?start+300000:Math.min(start+300000,other));
  const out=[];
  for(const [key,label,ix] of [['passing','Passing',1],['rushing','Rushing',1],['receiving','Receiving',2]]) {
    const i=block.indexOf('class="'+key+'-ctr"');
    if(i<0)continue;
    const next=block.slice(i+key.length+12).search(/class="[a-z-]+-ctr">\s*<table class="data-/);
    const part=block.slice(i,next<0?i+100000:i+key.length+12+next);
    const options=[];
    for(const m of part.matchAll(/<td class="name-element">\s*<span class="name-truncate">([\s\S]*?)<\/span>\s*<\/td>([\s\S]*?)<\/tr>/gi)) {
      const v=[...m[2].matchAll(/<td class="number-element">([\s\S]*?)<\/td>/gi)].map(x=>htmlText(x[1]));
      const y=v[ix]; if(!/^-?\d+$/.test(y||'')||!htmlText(m[1]))continue;
      options.push({label,name:htmlText(m[1]),value:y+' YDS'+(v[ix+1]&&/^\d+$/.test(v[ix+1])?' · '+v[ix+1]+' TD':''),yards:Number(y)});
    }
    options.sort((a,b)=>b.yards-a.yards);
    if(options.length){const {label,name,value}=options[0];out.push({label,name,value});}
  }
  return out;
}
function buildState(week, g, d, html, now=Date.now()) {
  const h=gameHeader(g,d,now), home=h.home.abbr==='BAL', ravens=home?h.home:h.away, opponent=home?h.away:h.home;
  if(ravens.abbr!=='BAL') throw new Error('CBS did not identify Baltimore');
  const usable=h.detailMatches && (h.state==='in'||h.state==='post'), s=usable?d.game_status||{}:{}, f=s.field_position||{}, lp=s.last_play||{}, drive=s.current_drive||{};
  const side=code(f.side), yd=num(f.yardline), down=num(f.down), distance=num(f.distance);
  const field=down>0&&yd!==null&&yd<=50&&[ravens.abbr,opponent.abbr].includes(side);
  const possessionId=String(f.team_in_possession||''), teamByID=[d?.hometeam,d?.awayteam].find(t=>t&&[t.id,t.teamId].some(id=>id!=null&&String(id)===possessionId));
  const foundPoss=[...html.matchAll(/data-team-abbr="([A-Z]{2,3})"\s+data-team-id="(\d+)"/g)].find(x=>x[2]===possessionId && [ravens.abbr,opponent.abbr].includes(code(x[1])));
  const poss=teamByID?code(teamByID.abbr):foundPoss?code(foundPoss[1]):'';
  const last=playRow(lp,ravens,opponent);
  const played=usable?htmlPlays(html):[];
  const rows=[last,...played.map(p=>playRow(p,ravens,opponent))].filter((p,i,a)=>p.text&&a.findIndex(q=>q.text===p.text)===i);
  const scoring=playRow(s.last_score,ravens,opponent);
  return {updatedAt:new Date(now).toISOString(),week,weekLabel:'Week '+week,gameId:String(g.id),state:h.state,statusText:h.statusText,period:h.period,clock:h.clock,network:h.network,stadium:h.stadium,
    ravens,opponent,ravensScore:ravens.score,opponentScore:opponent.score,possession:poss,redZone:f.redzone==='Yes',downDistanceText:field?down+' & '+(f.goal_to_go==='Yes'?'Goal':distance??'–')+' at '+side+' '+yd:'',
    fieldPositionLabel:field?side+' '+yd:'',fieldMarkerPct:field?(side===ravens.abbr?yd:100-yd):null,driveResult:clean(drive.result),
    lastPlay:rows[0]||{text:'',clock:'',period:'',scoreLine:''},recentPlays:rows.slice(0,6),scoringPlays:scoring.text?[scoring]:[],
    timeouts:{ravens:num((home?s.homescore:s.awayscore)?.timeouts_remaining),opponent:num((home?s.awayscore:s.homescore)?.timeouts_remaining)},
    teamStats:usable?statsFrom(html,home):[],playerLeaders:usable?leadersFrom(html,home):[],dataMode:rows.length?'play-by-play':'scoreboard-fallback',source:'CBS Sports'};
}
const cache=new Map();
async function page(url, ttl) {
  const now=Date.now(), prev=cache.get(url);
  if(prev?.pending || prev?.text && now<prev.until) return prev.pending||prev.text;
  if(cache.size>12) cache.delete(cache.keys().next().value);
  const pending=(async()=>{
    const r=await fetch(url,{headers:{Accept:'text/html'},redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!r.ok) throw new Error('CBS Sports HTTP '+r.status);
    const body=await r.text();
    if(body.length>6_000_000) throw new Error('CBS Sports response too large');
    cache.set(url,{text:body,until:Date.now()+ttl});
    return body;
  })();
  cache.set(url,{pending});
  try { return await pending; } catch(e) {cache.delete(url);throw e;}
}
async function loadCbs(season, week) {
  const now=Date.now();
  const games=parseWeek(await page(CBS+'/nfl/scoreboard/'+season+'/regular/'+week+'/',20_000),season);
  const game=games.find(g=>g.home.abbrev==='BAL'||g.away.abbrev==='BAL');
  if(!game)throw new Error('No Baltimore game on the Week '+week+' scoreboard');
  let detail=null, html='';
  try{html=await page(CBS+'/nfl/gametracker/live/'+encodeURIComponent(game.abbrev)+'/',12_000);detail=parseDetail(html,game.abbrev);}catch{}
  const ravens=buildState(week,game,detail,html,now);
  return {updatedAt:ravens.updatedAt, ravens, league:games.filter(g=>g.id!==game.id).map(g=>gameHeader(g,null,now))};
}
module.exports={loadCbs,parseWeek,parseDetail,buildState,gameHeader};
