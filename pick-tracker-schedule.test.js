const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {parseSchedule, scheduleCache} = require('./pick-tracker-schedule');

function fixture(score = '0') {
  const rows = ['season,game_type,week,espn,gameday,gametime,away_team,home_team,away_score,home_score,stadium'];
  for (let i = 0; i < 272; i++) {
    const w = Math.min(18,Math.floor(i / 16) + 1);
    const week = i < 16 ? 1 : w + 1 > 18 ? 18 : w;
    const adjustedWeek = i === 271 ? 18 : week;
    const day = adjustedWeek === 1 ? '2026-09-10' : '2026-12-03';
    rows.push(['2026','REG',adjustedWeek,401000000+i,day, i === 271 ? '' : '20:15',
      'LA','WAS',i === 0 ? score : '',i === 0 && score !== '' ? '7' : '', '"A, ""quoted"" stadium"'].join(','));
  }
  return rows.join('\r\n');
}

test('keeps original event IDs and team codes, recognizes zeros, and converts Eastern kickoff', () => {
  const data = parseSchedule(fixture(),2026);
  const {id,date,kickoffTbd,away,home,awayScore,homeScore} = data[1][0];
  assert.equal(data[1][0].venue, 'A, "quoted" stadium');
  assert.deepEqual({id,date,kickoffTbd,away,home,awayScore,homeScore}, {id:'401000000',date:'2026-09-11T00:15:00.000Z',kickoffTbd:false,away:'LAR',home:'WSH',awayScore:0,homeScore:7});
  assert.equal(data[13][0].date, '2026-12-04T01:15:00.000Z');
  assert.equal(data[13][0].awayScore,null);
  assert.equal(data[18][0].kickoffTbd,true);
  assert.throws(() => parseSchedule(fixture().split('\r\n').slice(0,30).join('\r\n'),2026),/incomplete/);
});
test('one refresh serves simultaneous weeks; restart and upstream errors preserve final scores', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pick-score-cache-'));
  try {
    let time = 10, calls = 0, body = fixture();
    const fetchImpl = async () => { calls++; return {ok:true,text:async()=>body}; };
    const get = scheduleCache({season:2026,dataDir:dir,fetchImpl,now:()=>time});
    const [first, second] = await Promise.all([get(),get(true)]);
    assert.equal(calls,1);
    assert.equal(first.games,second.games);
    body = fixture('');
    time += 160000;
    assert.equal((await get()).games[1][0].homeScore,7);
    const fail = async () => { throw new Error('upstream unavailable'); };
    const restart = scheduleCache({season:2026,dataDir:dir,fetchImpl:fail,now:()=>time+180000});
    const stale = await restart();
    assert.match(stale.error,/last saved/);
    assert.equal(stale.games[1][0].homeScore,7);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
