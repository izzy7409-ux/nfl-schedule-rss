'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const overlay=fs.readFileSync(path.join(root,'qss-overlay.html'),'utf8');

test('compact QSS ticker spotlights a newly observed row for 10 seconds, preserving history and visibility controls',()=>{
 const nodes=new Map(), jobs=new Map();
 let time=1000, next=0;
 const node=id=>{
  if(!nodes.has(id)){
   const modes=new Set();
   nodes.set(id,{innerHTML:'',classList:{toggle(k,on){on?modes.add(k):modes.delete(k)},contains:k=>modes.has(k)},setAttribute(){}});
  }
  return nodes.get(id);
 };
 const sandbox={document:{getElementById:node},Date:{now:()=>time},URL,URLSearchParams,location:{search:''},setInterval(){},
  setTimeout(fn,delay){const i=++next;jobs.set(i,{fn,at:time+delay});return i},clearTimeout(id){jobs.delete(id)},
  fetch:()=>new Promise(()=>{})};
 sandbox.window=sandbox;
 sandbox.globalThis=sandbox;
 vm.runInNewContext(fs.readFileSync(path.join(root,'supporter-spotlight.js'),'utf8'),sandbox);
 const code=overlay.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
 vm.runInNewContext(code,sandbox);
 const advance=ms=>{time+=ms;for(const [id,j] of jobs)if(j.at<=time){jobs.delete(id);j.fn()}};
 const render=(supporters,mode='compact',enabled=true)=>sandbox.updateSupporters({supporters,supportersMode:mode,showSupporters:enabled});
 const old={id:1,createdAt:1,name:'Earlier Fan',type:'DONATION',value:'$2'};
 const sub={id:2,createdAt:2,name:'New <Fan>',type:'NEW SUB',value:'SUB'};
 const gift={id:3,createdAt:3,name:'Gift Fan',type:'GIFTED',value:'5 GIFTS'};
 const hidden=id=>node(id).classList.contains('off');
 render([old]);
 assert.equal(hidden('supporters'),true); assert.equal(hidden('supportersMini'),false);
 assert.match(node('supportersMiniTrack').innerHTML,/Earlier Fan.*\$2/);
 render([sub,old]);
 assert.equal(hidden('supporters'),false); assert.equal(hidden('supportersMini'),true);
 assert.match(node('supportList').innerHTML,/is-highlighted[^]*New &lt;Fan&gt;[^]*SUB/);
 advance(5000);
 render([{...sub,avatarUrl:'https://example.test/avatar.png'},old]);
 assert.equal(jobs.size,1);
 render([gift,sub,old]);
 assert.match(node('supportList').innerHTML,/is-highlighted[^]*Gift Fan[^]*5 GIFTS/);
 advance(9999);
 assert.equal(hidden('supporters'),false);
 advance(1);
 assert.equal(hidden('supporters'),true); assert.equal(hidden('supportersMini'),false);
 render([gift,sub,old],'full');
 assert.equal(hidden('supporters'),false); assert.equal(hidden('supportersMini'),true);
 render([gift,sub,old],'compact',false);
 assert.equal(hidden('supporters'),true); assert.equal(hidden('supportersMini'),true);
 render([gift,sub,old]);
 assert.equal(hidden('supporters'),true); assert.equal(hidden('supportersMini'),false);
});
