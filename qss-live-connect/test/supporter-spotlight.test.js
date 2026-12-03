const { test } = require('node:test');
const assert = require('node:assert/strict');
const create = require('../supporter-spotlight');

test('spotlights only fresh unseen supporters and shrinks exactly 10 seconds after the latest event', () => {
  let n = 1786000000000, id=0;
  const timers = new Map(), changes = [];
  const ctl = create({
    now:()=>n,
    schedule:(fn,ms)=>{timers.set(++id,{fn,at:n+ms});return id},
    cancel:k=>timers.delete(k),
    onChange:row=>changes.push(row)
  });
  function step(ms) {
    n+=ms;
    for(const [k,t] of timers)if(t.at<=n){timers.delete(k);t.fn()}
  }
  const make = (name,type,ms=0)=>({id:n+ms,createdAt:n+ms,name,type});
  const past=make('Past','NEW SUB',-300000);
  assert.equal(ctl.update([past],true),null);
  const first=make('Sandra','NEW SUB');
  assert.equal(ctl.update([first,past],true).name,'Sandra');
  step(3000);
  assert.equal(ctl.update([{...first,avatarUrl:'updated'},past],true).avatarUrl,'updated');
  assert.equal(timers.size,1);
  const newGift=make('Ko','GIFTED MEMBERS');
  assert.equal(ctl.update([newGift,first,past],true).name,'Ko');
  step(9999);assert.equal(ctl.active().name,'Ko');
  step(1);assert.equal(ctl.active(),null);
  assert.deepEqual(changes,[null]);
  assert.equal(ctl.update([newGift,past],true),null);
  const history=make('History refresh','TIP',-300000);
  assert.equal(ctl.update([history,past],true),null);
  const muted=make('While Hidden','TIP');
  assert.equal(ctl.update([muted],false),null);
  assert.equal(ctl.update([muted,newGift],true),null);
  assert.equal(ctl.update([make('Live Tip','TIP'),muted],true).name,'Live Tip');
});
