'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const f=require('./ravens-cbs-feed');
const g={id:'1',abbrev:'NFL_20261213_TB@BAL',scheduledTime:'2026-12-13T18:00:00.000Z',
  away:{abbrev:'TB',nickname:'Buccaneers'},home:{abbrev:'BAL',nickname:'Ravens'},status:{kind:'scheduled'}};
const payload=x=>'<script>self.__next_f.push('+JSON.stringify([1,JSON.stringify([x])])+')</script>';
const pre={gameAbbr:g.abbrev,status:'SCHEDULED',awayteam:{abbr:'TB'},hometeam:{abbr:'BAL'}};
const when=Date.parse(g.scheduledTime);
test('CBS scoreboard identifies the correct Week 14 match and rejects unrelated content',()=>{
  assert.deepEqual(f.parseWeek(payload(g),2026),[g]);
  assert.throws(()=>f.parseWeek(payload({...g,home:{abbrev:'GB'}}),2026));
  assert.throws(()=>f.parseWeek('<html>Maintenance</html>',2026));
  const html="var current_game_scoreboard = JSON.parse('"+JSON.stringify(pre).replaceAll('"','&quot;')+"'.replace(/&quot;/g,'\"'));";
  assert.deepEqual(f.parseDetail(html,g.abbrev),pre);
  assert.throws(()=>f.parseDetail(html,'NFL_20261213_NO@CAR'),/wrong matchup/);
});
test('pregame and missing live scores are not shown as 0-0',()=>{
  const p=f.buildState(14,g,pre,'',when-1);
  assert.equal(p.state,'pre');assert.equal(p.ravensScore,null);assert.equal(p.opponent.abbr,'TB');
  assert.equal(f.buildState(14,g,pre,'',when+361000).state,'unknown');
});
test('a current scoreboard overrides stale pregame detail, preserving a real zero',()=>{
  const live={...g,status:{kind:'inProgress',quarter:1,clock:'11:08'},away:{...g.away,score:0},home:{...g.home,score:7}};
  const s=f.buildState(14,live,pre,'',when+400000);
  assert.equal(s.state,'in');assert.equal(s.ravensScore,7);assert.equal(s.opponentScore,0);assert.equal(s.clock,'11:08');
});
test('live detail supplies elapsed state, plays and stats without unsafe tags',()=>{
  const d={...pre,status:'IN_PROGRESS',game_status:{
    quarter:'2',time_remaining:'10:15',homescore:{total:'10',timeouts_remaining:'2'},awayscore:{total:'7',timeouts_remaining:'3'},
    field_position:{down:'2',distance:'5',side:'TB',yardline:'20',redzone:'Yes'},
    last_play:{description:'<img src=x> Henry rushes for 5',time_remaining:'10:50',quarter:'2'}
  }};
  const stats='<table class="team-stats"><tr class="stat-category"><td>Net Yards Rushing</td><td>31</td><td>60</td></tr></table>';
  const s=f.buildState(14,g,d,stats,when+400000);
  assert.equal(s.state,'in');assert.equal(s.clock,'10:15');assert.equal(s.timeouts.ravens,2);
  assert.equal(s.downDistanceText,'2 & 5 at TB 20');assert.equal(s.fieldMarkerPct,80);assert.equal(s.teamStats[0].ravens,'60');
  assert.match(s.lastPlay.text,/Henry rushes/);assert.ok(!s.lastPlay.text.includes('<'));
});
