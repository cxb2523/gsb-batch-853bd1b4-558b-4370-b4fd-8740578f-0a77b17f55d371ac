// Checks the aircraft systems against what a pilot is taught to expect.
//   node test/systems.mjs
import { FlightModel, Autopilot, KT, FT, D2R, stillAir } from '../js/fdm.js';
import { Systems } from '../js/systems.js';

const DT = 1 / 240, rows = [];
const row = (name, got, want, unit, tol) => rows.push({ name, got, want, unit, ok: Math.abs(got - want) <= tol });
const check = (name, pass, note = '') => rows.push({ name, got: pass ? 1 : 0, want: 1, unit: note, ok: !!pass });
const clear = { oat: 15, lwc: 0, precip: 0, humidity: 0.5, lat: 46, variation: 0 };
const deg = (a) => ((a / D2R) % 360 + 360) % 360;
const dAng = (a, b) => { let d = (a - b) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return d; };

function flying({ ias = 95, alt = 1500, heading = 0, throttle = 0.65 } = {}) {
  const fm = new FlightModel(stillAir);
  fm.reset({ alt, heading: heading * D2R, speed: ias * KT, pitch: 0.03, throttle });
  const sys = new Systems(fm), ap = new Autopilot(fm);
  ap.engage('alt');
  const run = (sec, wx = clear, each) => { for (let i = 0; i < sec / DT; i++) { ap.update(DT); fm.step(DT); sys.update(DT, wx); if (each && each(i * DT) === false) break; } };
  return { fm, sys, ap, run };
}

// ---- icing: fly level through freezing cloud and watch the aircraft degrade
{
  const { fm, sys, ap, run } = flying({ ias: 100 });
  run(40);
  fm.ctl.throttle = 0.8; run(60);
  const v0 = fm.out.ias / KT;
  run(480, { ...clear, oat: -7, lwc: 1 });
  check('Ice builds in freezing cloud', sys.ice > 0.8, `ice ${sys.ice.toFixed(2)} after 8 min`);
  row('Speed lost to severe ice at the same power', v0 - fm.out.ias / KT, 24, 'kt', 14);
  check('Still holding altitude at 80 % power with a full load of ice', fm.out.alt > 1450);
  check('Unheated pitot freezes over', sys.trapPitot !== null);
  // the propeller collects its own ice, and an unbalanced prop shakes the engine
  check('Propeller ices over in the same cloud', sys.propIce > 0.8, `propIce ${sys.propIce.toFixed(2)}`);
  check('Iced propeller runs the engine rough', fm.fx.rough > 0.1, `rough ${fm.fx.rough.toFixed(2)}`);
  // and the wing itself: maximum lift is down, so the same wing needs more speed to fly
  check('Wing ice costs maximum lift', fm.fx.ice > 0.8 && fm.fx.ice === sys.ice, `fx.ice ${fm.fx.ice.toFixed(2)}`);
}
{
  // stall speed with a full load of ice, measured the same way as the handbook check
  const stall = (ice) => { const { fm, sys, run } = flying({ ias: 70, alt: 1000, throttle: 0.12 }); let v = 0; fm.fx.ice = ice;
    run(200, clear, (t) => { fm.fx.ice = ice; if (t > 6 && fm.out.stalled > 0.3) { v = fm.out.tas / KT; return false; } }); return v; };
  const clean = stall(0), iced = stall(1);
  row('Stall speed rise with severe ice', iced - clean, 9, 'kt', 5);
}
{
  const { fm, sys, run } = flying();
  sys.sw.pitotHeat = true;
  run(240, { ...clear, oat: -7, lwc: 1 });
  check('Pitot heat keeps the airspeed alive', sys.trapPitot === null);
  run(900, { ...clear, oat: 12, lwc: 0 });
  check('Ice melts in warm air', sys.ice < 0.05, `ice ${sys.ice.toFixed(2)} after 15 min at +12 C`);
}

// ---- pitot blockage: the airspeed indicator behaves like an altimeter, then
// slides back to the truth when the ice clears (no frozen pressure left behind)
{
  const { fm, sys, ap, run } = flying({ ias: 100 });
  run(40); fm.ctl.throttle = 0.7; run(60);
  // a steady climb holding airspeed: the true IAS holds, so any change in the ASI is the fault
  ap.engage('ias'); ap.ias = fm.out.ias; fm.ctl.throttle = 0.95; run(10);
  const i0 = sys.ind.ias / KT, a0 = fm.out.alt;
  sys.fail('pitot'); run(1);
  run(60);
  const climbed = fm.out.alt - a0, dTrue = fm.out.ias / KT - i0, dInd = sys.ind.ias / KT - i0;
  check('Blocked pitot: the airspeed indicator climbs as the aircraft climbs', climbed > 60 && dInd > 8 && dInd > dTrue + 8,
    `alt +${climbed.toFixed(0)} m, true ${i0.toFixed(0)}->${(fm.out.ias / KT).toFixed(0)} kt, indicated +${dInd.toFixed(0)} kt`);
  check('Blocked pitot leaves the altimeter itself working', Math.abs(sys.ind.altInd - fm.out.altInd) < 15,
    `ind ${sys.ind.altInd.toFixed(0)} vs true ${fm.out.altInd.toFixed(0)} m`);
  // unblock it: no single-tick jump, and it is home within a few seconds
  const trueIas = fm.out.ias;
  sys.repair();
  let step = 0, prev = sys.ind.ias;
  for (let i = 0; i < 240 * 10; i++) {
    ap.update(DT); fm.step(DT); sys.update(DT, clear);
    step = Math.max(step, Math.abs(sys.ind.ias - prev)); prev = sys.ind.ias;
  }
  check('Clearing the pitot does not snap the airspeed needle', step / KT < 4, `biggest step ${(step / KT).toFixed(2)} kt`);
  row('Airspeed returns to the truth a few seconds after unblocking', sys.ind.ias / KT, fm.out.ias / KT, 'kt', 2);
  check('No frozen pressure is left in the pitot line', sys.trapPitot === null &&
    Math.abs(sys.linePitot - (fm.out.staticP + fm.out.dynP)) / fm.out.staticP < 0.002, `residual ${(Math.abs(sys.linePitot - (fm.out.staticP + fm.out.dynP))).toFixed(0)} Pa`);
}
// ---- static blockage: altimeter holds, VSI reads zero, airspeed still follows
// the real dynamic pressure; on clearing, everything walks back smoothly
{
  const { fm, sys, ap, run } = flying({ ias: 100 });
  run(40); fm.ctl.throttle = 0.7; run(60);
  ap.engage('ias'); ap.ias = fm.out.ias; fm.ctl.throttle = 0.95; run(10);
  sys.fail('static'); run(2);
  const heldAlt = sys.ind.altInd, a0 = fm.out.alt;
  run(60);
  check('Blocked static: altimeter holds the altitude it froze at', Math.abs(sys.ind.altInd - heldAlt) < 8,
    `held ${sys.ind.altInd.toFixed(0)} m while really at ${fm.out.alt.toFixed(0)} m`);
  check('Blocked static: vertical speed reads zero', Math.abs(sys.ind.vsInd) < 0.6, `${sys.ind.vsInd.toFixed(2)} m/s`);
  check('Blocked static: the aircraft is really climbing', fm.out.alt - a0 > 60, `+${(fm.out.alt - a0).toFixed(0)} m`);
  // the ASI still sees the real dynamic pressure through its own pitot
  let maxErr = 0;
  for (let i = 0; i < 240 * 20; i++) { fm.ctl.throttle = 0.6 + 0.3 * Math.sin(i * DT * 0.2); ap.update(DT); fm.step(DT); sys.update(DT, clear); maxErr = Math.max(maxErr, Math.abs(sys.ind.ias - fm.out.ias)); }
  row('Blocked static: airspeed still follows the true dynamic pressure', maxErr / KT, 0, 'kt', 2);
  // unblock it: altimeter walks home, VSI comes back, nothing jumps
  const beforeAlt = sys.ind.altInd;
  sys.repair();
  fm.step(DT); sys.update(DT, clear);
  check('Clearing the static does not snap the altimeter', Math.abs(sys.ind.altInd - beforeAlt) < 20,
    `${beforeAlt.toFixed(0)} -> ${sys.ind.altInd.toFixed(0)} m on the first tick`);
  run(10);
  row('Altimeter returns to the truth after unblocking', sys.ind.altInd, fm.out.altInd, 'm', 15);
  check('Vertical speed comes back after unblocking', Math.abs(sys.ind.vsInd - fm.out.vsInd) < 1.5,
    `ind ${sys.ind.vsInd.toFixed(1)} vs true ${fm.out.vsInd.toFixed(1)} m/s`);
  check('No frozen pressure is left in the static line', sys.trapStatic === null &&
    Math.abs(sys.lineStatic - fm.out.staticP) / fm.out.staticP < 0.002, `residual ${Math.abs(sys.lineStatic - fm.out.staticP).toFixed(0)} Pa`);
}
// ---- restart / switch airport: ice, traps and every instrument state reset
{
  const { fm, sys, ap, run } = flying({ ias: 100 });
  run(40);
  run(240, { ...clear, oat: -7, lwc: 1 });         // build ice
  sys.fail('pitot'); sys.fail('static'); run(2);    // block both ports
  check('Before reset: ice, a frozen pitot and a frozen static are all aboard',
    sys.ice > 0.2 && sys.trapPitot !== null && sys.trapStatic !== null, `ice ${sys.ice.toFixed(2)}`);
  sys.reset();                                       // what place() does on restart / airport switch
  check('Reset clears airframe and propeller ice', sys.ice === 0 && sys.propIce === 0 && fm.fx.ice === 0 && fm.fx.propIce === 0);
  check('Reset clears both trapping pressures', sys.trapPitot === null && sys.trapStatic === null && sys.linePitot === null && sys.lineStatic === null);
  check('Reset clears every injected failure', Object.keys(sys.failed).length === 0);
  fm.step(DT); sys.update(DT, clear);
  row('After reset the airspeed reads the truth again', sys.ind.ias / KT, fm.out.ias / KT, 'kt', 2);
  row('After reset the altimeter reads the truth again', sys.ind.altInd, fm.out.altInd, 'm', 15);
  check('After reset the engine runs clean', fm.fx.rough === 0 && fm.fx.cut === false);
}

// ---- vacuum failure: the attitude indicator leans over slowly, and no flag drops
{
  const { fm, sys, run } = flying();
  run(20);
  check('Gyros agree with the horizon when healthy', Math.abs(sys.ind.roll - fm.out.roll) < 0.01);
  sys.fail('vacuum');
  run(60);
  const e1 = Math.abs(sys.ind.roll - fm.out.roll) / D2R;
  run(240);
  const e2 = Math.abs(sys.ind.roll - fm.out.roll) / D2R;
  check('After a vacuum failure the attitude indicator is still nearly right a minute later', e1 < 4, `${e1.toFixed(1)} deg`);
  check('...and badly wrong five minutes later', e2 > 15, `${e2.toFixed(0)} deg`);
  check('Low-vacuum warning shows', sys.ind.lowVac);
}
// ---- heading gyro drift: about a degree every few minutes, needs resetting
{
  const { fm, sys, run } = flying({ heading: 90 });
  sys.syncHeading(); run(900);
  const drift = Math.abs(dAng(deg(sys.ind.heading), deg(fm.out.heading)));
  row('Heading gyro drift in 15 minutes', drift, 3.5, 'deg', 2.5);
}

// ---- compass errors (northern hemisphere)
{
  // accelerate on an east heading: the compass swings toward north ("accelerate north, decelerate south")
  const { fm, sys, run } = flying({ heading: 90, ias: 80, throttle: 0.5 });
  run(40);
  const c0 = deg(sys.ind.compass);
  fm.ctl.throttle = 1; let minC = c0;
  run(8, clear, () => { minC = Math.min(minC, deg(sys.ind.compass)); });
  check('Accelerating eastbound, the compass swings toward north', c0 - minC > 3, `${c0.toFixed(0)} -> ${minC.toFixed(0)}`);
}
{
  // roll into a turn from north: the compass first shows a turn the other way ("undershoot north")
  const { fm, sys, ap, run } = flying({ heading: 0 });
  run(40);
  ap.heading = 60 * D2R; let worst = 0;
  run(6, clear, () => { worst = Math.min(worst, dAng(deg(sys.ind.compass), deg(fm.out.heading))); });
  check('Turning east from north, the compass lags behind the turn', worst < -8, `${worst.toFixed(0)} deg behind`);
}
{
  const { fm, sys, ap, run } = flying({ heading: 180 });
  run(40);
  ap.heading = 240 * D2R; let lead = 0;
  run(6, clear, () => { lead = Math.max(lead, dAng(deg(sys.ind.compass), deg(fm.out.heading))); });
  check('Turning west from south, the compass leads the turn', lead > 8, `${lead.toFixed(0)} deg ahead`);
}
{
  const { fm, sys, run } = flying({ heading: 270 });
  run(60);
  row('In steady level flight the compass reads the heading', dAng(deg(sys.ind.compass), 270), 0, 'deg', 2);
}

// ---- electrics
{
  const { fm, sys, run } = flying();
  run(10); const v0 = sys.volts;
  sys.fail('alternator'); run(60);
  check('Alternator failure: bus drops to battery voltage and the warning lights', v0 > 27.5 && sys.volts < 25.5 && sys.ind.lowVolts, `${v0.toFixed(1)} -> ${sys.volts.toFixed(1)} V`);
  let t = 60; while (sys.powered && t < 4 * 3600) { sys.update(1, clear); t += 1; }   // the aircraft need not move for the battery to run down
  row('Battery life with everything left on', t / 60, 95, 'min', 40);
  check('With the battery flat the turn coordinator flags and the flaps are dead', sys.ind.tcFlag && !fm.fx.flapPower);
  sys.repair();
}
// ---- magneto check on the ground at 1800 rpm
{
  const fm = new FlightModel(stillAir); fm.reset({});
  const sys = new Systems(fm);
  const run = (sec) => { for (let i = 0; i < sec / DT; i++) { fm.step(DT); sys.update(DT, clear); } };
  for (let k = 0; k < 40; k++) { run(1); fm.ctl.throttle += 0.004 * (1800 - fm.out.rpm) / 100; }
  const both = fm.out.rpm; sys.sw.magnetos = 1; run(6);
  row('Magneto check: RPM drop on one magneto', both - fm.out.rpm, 90, 'rpm', 60);
  sys.sw.magnetos = 0; run(4);
  check('Magnetos off stops the engine', !fm.out.firing);
}
// ---- fuel selector
{
  const { fm, sys, run } = flying();
  sys.sw.tank = 'left'; fm.fuel = 6; sys.tanks = [0.15, 5.85]; sys.lastFuel = 6;
  run(120);
  check('Running a tank dry stops the engine with fuel still aboard', !fm.out.firing && fm.fuel > 5, `${fm.fuel.toFixed(1)} kg left in the other tank`);
  sys.sw.tank = 'both'; run(8);
  check('Switching tanks brings it back (the propeller is still windmilling)', fm.out.firing);
}
// ---- oil loss ends in a seized engine
{
  const { fm, sys, run } = flying();
  sys.fail('oil'); run(60);
  check('Oil pressure falls first', sys.ind.oilP < 5 && fm.out.firing);
  run(400);
  check('...then the engine seizes', sys.seized && !fm.out.firing);
}

const pad = (s, n) => String(s).padEnd(n);
let bad = 0;
for (const r of rows) { if (!r.ok) bad++; console.log(`${r.ok ? '  ok  ' : ' MISS '}${pad(r.name, 76)}${typeof r.want === 'number' && r.unit !== '' && !isNaN(r.got) && r.want !== 1 ? pad(r.got.toFixed(1), 8) + pad(r.want, 6) : ''}${r.unit}`); }
console.log(`\n${rows.length - bad}/${rows.length}\n`);
