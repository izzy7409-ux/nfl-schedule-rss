'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const {test} = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-pickem-'));
process.env.PICK_TRACKER_DATA_DIR = dir;
process.env.PICKEM_CONTROL_SECRET = 'test-pickem-control';
const gamesCsv = () => [
  'season,game_type,week,espn,gameday,gametime,away_team,home_team,away_score,home_score,location,roof,stadium,spread_line,total_line,temp,wind',
  ...Array.from({length:272},(_,i) => {
    const week = i >= 255 ? 18 : 1 + Math.floor(i / 15);
    const closed = i % 2 === 0;
    return ['2026','REG',week,501000000+i,week < 13 ? '2026-09-13' : '2026-12-06',
      i === 271 ? '' : '13:00',closed?'LA':'BAL',closed?'WAS':'BUF',week < 13 ? 0 : '',
      week < 13 ? 7 : '', 'Home',closed?'dome':'outdoors','Test Stadium',closed?'3':'-2.5','44.5','',''].join(',');
  })
].join('\n');

const realFetch = global.fetch;
const RealDate = Date;
let sources = [], unavailable = false;
global.fetch = async (url, opts) => {
  const host = new URL(url).hostname;
  if (host === '127.0.0.1') return realFetch(url, opts);
  sources.push(host);
  if (host === 'raw.githubusercontent.com') return new Response(unavailable ? '' : gamesCsv(), {status:unavailable ? 503 : 200});
  return new Response('', {status:403});
};
global.Date = class extends RealDate {
  constructor(...args) {super(...(args.length ? args : ['2026-12-04T00:00:00Z']));}
  static now() {return +new RealDate('2026-12-04T00:00:00Z');}
};
const {handle,buildRegularSlate} = require('./pickem');
const {parseSchedule} = require('./pick-tracker-schedule');

test('nflverse rows keep event IDs, team names, records, lines, and TBD kickoff', () => {
  const schedule = parseSchedule(gamesCsv(),2026);
  const slate = buildRegularSlate(schedule,13);
  assert.equal(slate.length,15);
  assert.equal(slate[0].home.fullName,'Washington Commanders');
  assert.equal(slate[0].home.record,'90-0');
  assert.equal(slate[0].indoor,true);
  assert.equal(slate[0].weather,'Indoors');
  assert.deepEqual(slate[0].spread, {text:'WSH -3',overUnder:44.5,provider:'nflverse'});
  assert.equal(slate[1].spread.text,'BAL -2.5');
  assert.equal(buildRegularSlate(schedule,18).find(g=>g.id==='501000271').kickoff.time,'TBD');
  assert.equal(buildRegularSlate(schedule,1)[0].away.score,0);
});

test('weekly control pages and authenticated actions update the public on-air feed', async () => {
  const server = http.createServer(async (req,res) => {
    if (!await handle(req,res,new URL(req.url,'http://127.0.0.1'))) res.writeHead(404).end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const host = 'http://127.0.0.1:'+server.address().port;
  const get = p => realFetch(host+p);
  const act = (action, extra={}, key='test-pickem-control') => realFetch(host+'/api/pickem-control',{
    method:'POST',headers:{'Content-Type':'application/json','X-Control-Key':key},body:JSON.stringify({action,...extra})
  });
  try {
    assert.equal((await get('/pickem-control')).status,403);
    assert.match(await (await get('/pickem-control?key=test-pickem-control')).text(), /PRP Weekly Pick'em Control/);
    assert.equal((await get('/pickem?layout=right')).status,200);
    const ctl = new AbortController();
    const stream = await realFetch(host+'/api/pickem-stream',{signal:ctl.signal});
    try {
      const reader=stream.body.getReader();
      const decoder=new TextDecoder();
      const initial=JSON.parse(decoder.decode((await reader.read()).value).trim().slice(6));
      assert.equal(initial.totalGames,15);
      assert.equal(initial.week,13);
      assert.equal((await act('next',{},'bad-key')).status,403);
      const next = await (await act('next')).json();
      assert.equal(next.state.selectedIndex,1);
      const changed=JSON.parse(decoder.decode((await reader.read()).value).trim().split('\n\n')[0].slice(6));
      assert.equal(changed.game.id,next.state.game.id);
      assert.equal((await (await get('/api/pickem-state')).json()).selectedIndex,1);
      assert.equal((await (await act('prev')).json()).state.selectedIndex,0);
      assert.equal((await (await act('last')).json()).state.selectedIndex,14);
      assert.equal((await (await act('next')).json()).state.selectedIndex,0);
      assert.equal((await (await act('setIndex',{index:3})).json()).state.selectedIndex,3);
      assert.equal((await act('setIndex',{index:'not-a-number'})).status,400);
      unavailable = true;
      const refreshed=await (await act('refresh')).json();
      assert.equal(refreshed.state.totalGames,15);
      assert.equal(refreshed.state.selectedIndex,3);
      assert.equal(sources.includes('site.api.espn.com'),false);
    } finally {ctl.abort();}
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise(r=>server.close(r));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('control shows no-games errors instead of an indefinite loading state',async () => {
  const doc = new Map();
  const txt = fs.readFileSync(path.join(__dirname,'pickem-control.html'),'utf8').split('<script>')[1].split('</script>')[0];
  vm.runInNewContext(txt,{
    URLSearchParams, location:{search:'?key=test'}, Date, JSON,
    document:{getElementById:id=>{if (!doc.has(id))doc.set(id,{removeAttribute(){},replaceChildren(){}});return doc.get(id);}},
    fetch:async()=>({ok:true,json:async()=>({game:null,lastError:'Schedule delayed'})}),
    addEventListener(){},setInterval(){}
  });
  await new Promise(setImmediate);
  assert.equal(doc.get('status').textContent,'Schedule delayed');
  assert.equal(doc.get('position').textContent,'0 games');
});
