'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { items } = require('../streamlabs-events');
const hour = require('../lib/happy-hour');
const qss = require('../lib/qss-state');
const { startAutomation } = require('../lib/automation');

test('USD thresholds are exact, editable and validated', () => {
  const active = hour.change({},'setHappyHourEnabled',{enabled:true},1000);
  const count = (kind, amount, currency = 'USD', label = '') =>
    hour.record(active,{kind,amount,currency,label,createdAt:2000},kind).count;
  assert.equal(count('superchat',9.98),0);
  assert.equal(count('superchat',9.99),1);
  assert.equal(count('superchat',30),1);
  assert.equal(count('superchat',30,'CAD'),0);
  assert.equal(count('superchat',30,'USD','SUPER STICKER'),0);
  assert.equal(count('donation',9.99),0);
  assert.equal(count('donation',10),1);
  assert.throws(()=>hour.change(active,'saveHappyHourThresholds',{superChatCents:0,tipCents:1000}));
  const newRule = hour.change(active,'saveHappyHourThresholds',{superChatCents:500,tipCents:1000});
  assert.equal(hour.record(newRule,{kind:'superchat',amount:5,currency:'USD',createdAt:2000},'x').count,1);
  assert.equal(hour.record(active,{kind:'superchat',amount:30,currency:'USD',createdAt:999},'stale').count,0);
});

test('actual Streamlabs receiver writes one durable count per qualifying event', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'qss-happy-hour-'));
  process.env.QSS_DATA_DIR = dir;
  const socket = new EventEmitter();
  socket.disconnect = () => {};
  let runtime;
  const first = async () => await qss.readState();
  const count = async () => (await first()).happyHour.count;
  const emit = (type, message, scope = 'youtube_account', flags = {}) => {
    socket.emit('event',{type,for:scope,message,...flags});
  };
  try {
    await qss.saveConfig({ streamlabsToken:'fake-test-token' });
    runtime = startAutomation({connect:()=>socket,interval:()=>0,cancel:()=>{}});
    await runtime.ready;
    assert.deepEqual(qss.publicState(await first()).happyHour,{enabled:false,count:0,episode:'',superChatCents:999,tipCents:1000});
    emit('superchat',[{_id:'off',name:'Fan',amount:'9990000',currency:'USD'}]);
    assert.equal(await count(),0);
    await qss.applyAction({action:'setHappyHourEnabled',enabled:true});
    emit('superchat',[{_id:'chat1',name:'Fan',amount:'9990000',currency:'USD'},{_id:'below',name:'Fan',amount:'9980000',currency:'USD'}]);
    emit('superchat',[{_id:'chat1',name:'Fan',amount:'9990000',currency:'USD'}]);
    emit('donation',[{_id:'tip1',name:'Fan',amount:'10.00',currency:'USD'}],'streamlabs');
    emit('membershipGift',[{_id:'batch1',name:'Giver',gift_count:2,formatted_amount:'$9.98'},{_id:'batch2',name:'Giver',amount:1}]);
    emit('subscription',[{_id:'recipient-a',name:'Member',gifter:'Giver'},{_id:'recipient-b',name:'Member 2',gifter:'Giver'}]);
    emit('membershipGift',[{_id:'batch1',name:'Giver',amount:2}]);
    emit('superchat',[{_id:'test1',name:'Fan',amount:'9990000',currency:'USD'}],'youtube_account',{isTest:true});
    emit('superchat',[{name:'Fan',amount:'9990000',currency:'USD'}]);
    assert.equal(await count(),3);
    assert.equal(items({type:'donation',message:[{id:1,name:'X',amount:10}]})[0].currency,'');
    const s=await first();
    assert.equal(s.happyHour.countedIds.length,3);
    assert.equal('countedIds' in qss.publicState(s).happyHour,false);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir,'qss-overlay/state.json'),'utf8')).happyHour.count,3);
    await qss.applyAction({action:'undoHappyHour'});
    assert.equal(await count(),2);
    await qss.applyAction({action:'addHappyHour'});
    assert.equal(await count(),3);
    await qss.applyAction({action:'setHappyHourEnabled',enabled:false});
    emit('superchat',[{_id:'off2',name:'Fan',amount:'9990000',currency:'USD'}]);
    assert.equal(await count(),3);
    await qss.applyAction({action:'resetHappyHour'});
    await qss.applyAction({action:'setHappyHourEnabled',enabled:true});
    emit('superchat',[{_id:'off2',name:'Fan',amount:'9990000',currency:'USD'}]);
    assert.equal(await count(),0);
    await qss.ingestEvent({kind:'superchat',eventId:'manual',amount:55,currency:'USD',name:'Fan',counterEligible:true});
    assert.equal(await count(),0);
  } finally {
    runtime?.stop();
    await fs.rm(dir,{force:true,recursive:true});
  }
});
