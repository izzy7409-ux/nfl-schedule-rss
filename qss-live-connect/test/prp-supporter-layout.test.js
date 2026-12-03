'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
test('PRP compacts independently, highlights the real new row, then restores the strip',()=>{
  const nodes=new Map(), timers=new Map();
  let time=10000, seq=0;
  const node=id=>{
    if(!nodes.has(id)){
      const classes=new Set(), attrs={};
      nodes.set(id,{dataset:{},innerHTML:'',attrs,classList:{toggle(c,v){v?classes.add(c):classes.delete(c)},contains:c=>classes.has(c)},setAttribute(k,v){attrs[k]=v}});
    }
    return nodes.get(id);
  };
  const api={document:{getElementById:node},Date:{now:()=>time},URL,URLSearchParams,location:{search:''},setInterval(){},addEventListener(){},setTimeout(fn,ms){timers.set(++seq,{fn,at:time+ms});return seq},clearTimeout(id){timers.delete(id)},fetch:()=>new Promise(()=>{})};
  api.window=api;
  vm.runInNewContext(read('supporter-spotlight.js'),api);
  vm.runInNewContext(read('prp-overlay.html').match(/<script>\s*([\s\S]*?)<\/script>/)[1],api);
  const old={id:1,createdAt:1,name:'Earlier Sub',type:'NEW SUB'};
  const latest={id:2,createdAt:time,name:'A & B',type:'GIFTED MEMBERS',value:'5 GIFTS'};
  const update=(supporters,mode='compact',show=true)=>api.renderSupporters({supporters,supportersMode:mode,showSupporters:show});
  update([old]);assert.equal(node('supporters').attrs['aria-hidden'],'true');
  assert.match(node('supporterStripTrack').innerHTML,/Earlier Sub.*SUB/);
  update([latest,old]);assert.equal(node('supporters').attrs['aria-hidden'],'false');
  assert.match(node('supportList').innerHTML,/current-supporter[^]*A &amp; B[^]*5 GIFTS/);
  time+=10000;for(const [id,t] of timers)if(t.at<=time){timers.delete(id);t.fn()}
  assert.equal(node('supporterStrip').attrs['aria-hidden'],'false');
  update([latest,old],'full');assert.equal(node('supporters').attrs['aria-hidden'],'false');
  assert.doesNotMatch(node('supportList').innerHTML,/current-supporter/);
  update([latest,old],'compact',false);assert.equal(node('supporterStrip').attrs['aria-hidden'],'true');
});
