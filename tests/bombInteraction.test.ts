import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type Actor,type PlayerInput} from '../src/game/types';
import {setActiveMap} from '../src/game/map';
import {botObjective} from '../src/game/botTactics';
import {canPlant,canDefuse} from '../src/game/bombInteraction';

beforeEach(()=>setActiveMap('desert'));
const DT=1/60;
const HOLD:PlayerInput={...EMPTY_INPUT,interact:true};
const place=(a:Actor,p:{x:number;y?:number;z:number})=>Object.assign(a,{x:p.x,y:p.y??0,z:p.z,groundY:p.y??0,verticalSpeed:0,climbing:false,moving:false,crouched:false,shotTime:-10});
const tick=(sim:Simulation,n:number,input:PlayerInput=EMPTY_INPUT)=>{for(let i=0;i<n;i++)sim.update(DT,input);};
/** Deterministic demolition fixture: every actor is input-driven so combat AI
 * cannot disturb the interaction chain under test. Bot counts are raised while
 * still in the menu so multi-CT guard elections can be exercised. */
function fixture(teammates=4){
 const sim=new Simulation(10);
 sim.setBotCounts(teammates,4);
 sim.start('demolition');
 const s=sim.state;
 for(const a of s.actors)a.player=true;
 return sim;
}
function plantBomb(sim:Simulation){
 const s=sim.state;const t=s.actors.find(a=>a.id===s.bomb.carrierId)!;
 s.player=t;place(t,s.sites[0]);
 tick(sim,180,HOLD);
 assert.equal(s.bomb.status,'planted');
 return t;
}
function ctOnBomb(sim:Simulation,id=0,kit=true){
 const s=sim.state;const ct=s.actors[id];
 s.player=ct;ct.defuseKit=kit;place(ct,s.bomb);
 return ct;
}

test('a full plant then defuse completes and locks the round result',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;ctOnBomb(sim);
 tick(sim,299,HOLD);
 assert.equal(s.bomb.status,'planted');
 tick(sim,1,HOLD);
 assert.equal(s.bomb.status,'defused');
 assert.equal(s.winner,'blue');assert.match(s.roundReason!,/拆除/);
 assert.equal(sim.events.filter(e=>e.type==='defuseComplete').length,1);
 // Further ticks inside the round-end window must never rewrite the decided round.
 const snapshot=JSON.stringify({status:s.bomb.status,winner:s.winner,phase:s.phase,score:[s.blueScore,s.redScore]});
 tick(sim,180,HOLD);
 assert.equal(JSON.stringify({status:s.bomb.status,winner:s.winner,phase:s.phase,score:[s.blueScore,s.redScore]}),snapshot);
});

test('plant progress zeroes and ownership clears on release, jump, firing and weapon switch',()=>{
 const sim=fixture();const s=sim.state;
 const t=s.actors.find(a=>a.id===s.bomb.carrierId)!;s.player=t;
 for(const cancel of ['release','jump','fire','switch'] as const){
  place(t,s.sites[0]);t.guns[t.weapon].cooldown=0;
  tick(sim,90,HOLD);
  assert.ok((s.bomb.plantProgress??0)>.45,`${cancel}: accumulated a partial plant`);
  if(cancel==='release')tick(sim,1,EMPTY_INPUT);
  else if(cancel==='jump')tick(sim,1,{...HOLD,jump:true});
  else if(cancel==='fire')tick(sim,1,{...HOLD,fire:true});
  else tick(sim,1,{...HOLD,switchWeapon:'pistol'});
  assert.equal(s.bomb.status,'carried',cancel);
  assert.equal(s.bomb.plantProgress,0,`${cancel} zeroes the bar`);
  assert.equal(s.bomb.planterId,null,`${cancel} releases ownership`);
  tick(sim,1);place(t,s.sites[0]);
 }
});

test('planting stops the instant the carrier becomes airborne or leaves the site',()=>{
 const sim=fixture();const s=sim.state;
 const t=s.actors.find(a=>a.id===s.bomb.carrierId)!;s.player=t;
 place(t,s.sites[0]);tick(sim,60,HOLD);assert.ok((s.bomb.plantProgress??0)>0);
 t.verticalSpeed=3;t.y=(t.groundY??0)+.25; // forced airborne state, no geometry on desert
 tick(sim,1,HOLD);
 assert.equal(s.bomb.plantProgress,0);assert.equal(s.bomb.planterId,null);
 place(t,s.sites[0]);tick(sim,60,HOLD);
 place(t,{x:0,z:0}); // well outside both sites
 tick(sim,1,HOLD);
 assert.equal(s.bomb.plantProgress,0);assert.equal(s.bomb.planterId,null);
});

test('defuse progress zeroes and ownership clears on release, firing and weapon switch',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;const ct=ctOnBomb(sim);
 for(const cancel of ['release','fire','switch'] as const){
  place(ct,s.bomb);ct.guns[ct.weapon].cooldown=0;
  tick(sim,120,HOLD);
  assert.ok(s.bomb.progress>.35,`${cancel}: accumulated a partial defuse`);
  if(cancel==='release')tick(sim,1,EMPTY_INPUT);
  else if(cancel==='fire')tick(sim,1,{...HOLD,fire:true});
  else tick(sim,1,{...HOLD,switchWeapon:'pistol'});
  assert.equal(s.bomb.progress,0,`${cancel} zeroes the bar`);
  assert.equal(s.bomb.defuserId,null,`${cancel} releases ownership`);
 }
});

test('defuse cancels when the defuser walks, jumps or leaves interaction range',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;const ct=ctOnBomb(sim);
 // Open ground lets the defuser actually take a step; authored site cells are
 // wall-locked, so pose breaks there are covered by the predicate test below.
 Object.assign(s.bomb,{x:0,y:0,z:8});place(ct,{x:0,z:8});
 tick(sim,60,HOLD);assert.ok(s.bomb.progress>0);
 tick(sim,1,{...HOLD,moveX:1});
 assert.equal(ct.moving,true,'the defuser really walked');
 assert.equal(s.bomb.progress,0);assert.equal(s.bomb.defuserId,null);
 // jump
 place(ct,{x:0,z:8});tick(sim,60,HOLD);
 ct.verticalSpeed=3;ct.y=(ct.groundY??0)+.25;
 tick(sim,1,HOLD);
 assert.equal(s.bomb.progress,0);assert.equal(s.bomb.defuserId,null);
 // range
 place(ct,{x:0,z:8});tick(sim,60,HOLD);
 place(ct,{x:6,z:8});
 tick(sim,1,HOLD);
 assert.equal(s.bomb.progress,0);assert.equal(s.bomb.defuserId,null);
});

test('an interrupted defuse restarts from zero under a newly elected defuser',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;
 for(const a of s.actors.filter(a=>a.faction==='t'))a.health=0;
 const first=s.actors[0],second=s.actors[1];
 s.player=first;first.defuseKit=true;second.defuseKit=true;
 place(first,s.bomb);
 tick(sim,90,HOLD);
 assert.equal(s.bomb.defuserId,first.id);
 const partial=s.bomb.progress;assert.ok(partial>.25);
 // First defuser is dragged away: the hold breaks and the slot is released.
 place(first,{x:18,z:18});
 tick(sim,3,HOLD);
 assert.equal(s.bomb.defuserId,null);assert.equal(s.bomb.progress,0);
 // A second CT reaches the bomb and must start from nothing.
 s.player=second;place(second,s.bomb);
 tick(sim,60,HOLD);
 assert.equal(s.bomb.defuserId,second.id);
 assert.ok(s.bomb.progress>0&&s.bomb.progress<partial,'restart must not inherit the old bar');
 // The first CT coming back cannot steal the slot while the owner keeps holding.
 place(first,s.bomb);
 tick(sim,30,HOLD);
 assert.equal(s.bomb.defuserId,second.id);
 tick(sim,400,HOLD);
 assert.equal(s.bomb.status,'defused');assert.equal(s.winner,'blue');
});

test('only one CT ever holds the defuse slot; the rest guard',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;
 for(const a of s.actors.filter(a=>a.faction==='t'))a.health=0;
 // Relocate the bomb to open ground so several CTs can stand within range at once.
 Object.assign(s.bomb,{x:0,y:0,z:8});
 // Real CT bots share the same interaction state as the player.
 s.player.health=0;
 for(const a of s.actors)a.player=(a.id===0);
 const bots=s.actors.filter(a=>a.faction==='ct'&&!a.player);
 assert.ok(bots.length>=2,'fixture roster has multiple CT bots');
 bots.forEach((a,i)=>{a.defuseKit=true;place(a,{x:(i-(bots.length-1)/2)*0.9,z:8});});
 const elected=new Set<number>();
 let engaged=false;
 for(let frame=0;frame<120&&s.bomb.status==='planted';frame++){
  sim.update(DT,EMPTY_INPUT);
  if(s.bomb.defuserId!==null){
   engaged=true;elected.add(s.bomb.defuserId);
   const defusers=bots.filter(a=>botObjective(a,s).role==='defuse');
   assert.equal(defusers.length,1,`frame ${frame}: exactly one defuser role`);
   assert.equal(defusers[0].id,s.bomb.defuserId);
  }
 }
 assert.ok(engaged,'a bot takes the defuse slot');
 assert.equal(elected.size,1,'the owner never churns while it keeps holding');
 assert.ok(s.bomb.progress>0);
});

test('a defuser death releases the slot and another CT finishes from zero',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;
 for(const a of s.actors.filter(a=>a.faction==='t'))a.health=0;
 const first=s.actors[0],second=s.actors[1];
 s.player=first;first.defuseKit=true;second.defuseKit=true;
 place(first,s.bomb);place(second,s.bomb);
 tick(sim,90,HOLD);
 assert.equal(s.bomb.defuserId,first.id);
 first.health=0;
 tick(sim,5);
 assert.notEqual(s.bomb.defuserId,first.id);
 assert.equal(s.bomb.progress,0);
 s.player=second;
 tick(sim,420,HOLD);
 assert.equal(s.bomb.status,'defused');assert.equal(s.winner,'blue');
});

test('fuse arbitration on the same tick: exact tie detonates, a sliver of time defuses',()=>{
 for(const [margin,expected,winner] of [[0,'exploded','red'],[0.001,'defused','blue']] as const){
  const sim=fixture();plantBomb(sim);
  const s=sim.state;const ct=ctOnBomb(sim);
  s.bomb.defuserId=ct.id;s.bomb.progress=.998;s.bomb.timer=.01+margin;
  tick(sim,1,HOLD);
  assert.equal(s.bomb.status,expected,`margin ${margin}`);
  assert.equal(s.winner,winner);
  assert.equal(s.phase,'roundEnd');
  // A terminal bomb state is final within the same tick and afterwards.
  tick(sim,60,HOLD);
  assert.equal(s.bomb.status,expected);assert.equal(s.winner,winner);
 }
});

test('detonation resolves the round immediately and survives later ticks',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;const ct=ctOnBomb(sim);
 // Park the CT well out of range so only the fuse decides the outcome.
 place(ct,{x:18,z:18});
 s.bomb.timer=DT*.5;
 tick(sim,1,HOLD);
 assert.equal(s.bomb.status,'exploded');assert.equal(s.winner,'red');
 assert.match(s.roundReason!,/引爆/);
 assert.equal(s.bomb.progress,0);assert.equal(s.bomb.defuserId,null);
 // Stay inside the 4 s round-end window: the decided outcome must not be
 // rewritten by later ticks, and no reward/round event may fire a second time.
 const frozen=JSON.stringify({status:s.bomb.status,winner:s.winner,phase:s.phase,score:[s.blueScore,s.redScore]});
 const rewardsBefore=sim.events.filter(e=>e.type==='roundReward').length;
 tick(sim,180,HOLD);
 assert.equal(JSON.stringify({status:s.bomb.status,winner:s.winner,phase:s.phase,score:[s.blueScore,s.redScore]}),frozen);
 assert.equal(sim.events.filter(e=>e.type==='roundReward').length,rewardsBefore);
});

test('bots elect one defuser, hold it through completion and re-elect after an interruption',()=>{
 const sim=new Simulation(42);sim.start('demolition');
 const s=sim.state;
 // CTs are passive input dummies that cannot kill; T bots and CT bots use real brains.
 for(const a of s.actors.filter(a=>a.faction==='ct')){a.player=true;a.health=1_000_000;}
 let planted=false;
 for(let frame=0;frame<120*60&&s.phase==='playing';frame++){sim.update(DT);if(s.bomb.status==='planted'){planted=true;break;}}
 assert.ok(planted,'T bot plants autonomously');
 for(const a of s.actors.filter(a=>a.faction==='t'))a.health=0;
 for(const a of s.actors){a.player=(a.id===0);}
 s.player.health=0;
 // Open ground gives every bot a real reachable cell around the bomb.
 Object.assign(s.bomb,{x:0,y:0,z:8});
 const bots=s.actors.filter(a=>a.faction==='ct'&&!a.player);
 bots.forEach((a,i)=>{a.defuseKit=true;place(a,{x:(i-(bots.length-1)/2)*0.9,z:8});});
 let owner:number|null=null;
 for(let frame=0;frame<60&&s.bomb.status==='planted';frame++){
  sim.update(DT);
  if(s.bomb.defuserId!==null){owner??=s.bomb.defuserId;assert.equal(s.bomb.defuserId,owner,'owner stable while holding');}
 }
 assert.notEqual(owner,null);assert.ok(s.bomb.progress>0);
 // Interrupt the owner by removing it from the bomb: the slot must detach from
 // that actor and its half-finished bar must be wiped before anyone restarts.
 const ownerActor=s.actors[owner!];
 place(ownerActor,{x:18,z:18});
 let sawReset=false;
 for(let frame=0;frame<60&&s.bomb.status==='planted';frame++){
  sim.update(DT);
  if(s.bomb.defuserId!==owner){sawReset=true;assert.equal(s.bomb.defuserId===null||s.bomb.progress<0.05,true);break;}
 }
 assert.ok(sawReset,'the interrupted owner loses the slot');
 assert.notEqual(s.bomb.defuserId,owner,'a different bot is re-elected');
 for(let frame=0;frame<400&&s.bomb.status==='planted';frame++)sim.update(DT);
 assert.equal(s.bomb.status,'defused');assert.equal(s.winner,'blue');
 assert.ok(sim.events.some(e=>e.type==='defuseComplete'&&e.actorId!==owner));
});

test('the shared hold rules reject every broken plant/defuse condition',()=>{
 const sim=fixture();plantBomb(sim);
 const s=sim.state;
 const carrier=s.actors.find(a=>a.hasBomb);
 assert.equal(carrier,undefined,'nobody carries after planting');
 const t=s.actors.find(a=>a.faction==='t')!;t.hasBomb=true;s.bomb.status='carried';s.bomb.carrierId=t.id;
 place(t,s.sites[0]);
 const held=new Set<number>([t.id]);const ctx={held,time:s.time,dt:DT};
 assert.equal(canPlant(s,t,ctx),true);
 held.clear();assert.equal(canPlant(s,t,ctx),false,'release blocks plant');
 held.add(t.id);t.moving=true;assert.equal(canPlant(s,t,ctx),false,'movement blocks plant');
 t.moving=false;t.verticalSpeed=2;t.y=(t.groundY??0)+.2;assert.equal(canPlant(s,t,ctx),false,'airborne blocks plant');
 t.verticalSpeed=0;t.y=0;
 // restore planted bomb for defuse predicates
 s.bomb.status='planted';s.bomb.carrierId=null;
 const ct=s.actors[0];place(ct,s.bomb);
 const dHeld=new Set<number>([ct.id]);const dCtx={held:dHeld,time:s.time,dt:DT};
 assert.equal(canDefuse(s,ct,dCtx),true);
 dHeld.clear();assert.equal(canDefuse(s,ct,dCtx),false,'release blocks defuse');
 dHeld.add(ct.id);ct.moving=true;assert.equal(canDefuse(s,ct,dCtx),false,'movement blocks defuse');
 ct.moving=false;place(ct,{x:s.bomb.x+8,z:s.bomb.z});assert.equal(canDefuse(s,ct,dCtx),false,'range blocks defuse');
});
