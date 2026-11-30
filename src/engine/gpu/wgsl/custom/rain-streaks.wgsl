// Rain streaks (world/rain.ts).
// Each instance one drop (rain-shared.wgsl dropAt), drawn as a camera-facing streak quad:
// length = fall speed × exposure time (motion blur), width from drop diameter.

/** Camera exposure time (s): streak length is distance fallen in that interval. */
const EXPOSURE = 1.0 / 30.0;

fn skylit(p: vec3f) -> bool {
  for (var i = 0; i < SKY_SLOTS; i++) {
    let s = cu.uSky[i];
    if (abs(p.x - s.x) < s.z && abs(p.z - s.y) < s.w) { return true; }
  }
  return false;
}

@vertex fn vs_main(v: VIn, @location(4) aSeed: vec4f) -> RainOut {
  let cam = frame.camPos.xyz;
  let d = dropAt(aSeed, cam);
  let toP = d.p - cam;
  let dist = length(toP);
  // Horizontal half-width of rain box: fade before exiting box
  let reach = dist / (0.5 * cu.uBox.x);
  // Distant streaks are 1–2 px and already fading: cull early (farDrop) from 55% half-width, 70% at edge
  let farDrop = smoothstep(0.55, 1.0, reach) * 0.7;
  if (!d.keep || (indoors(d.p) && !skylit(d.p)) || d.p.y < landing(d.p.xz).x
      || rainHash(aSeed.yzx * 29.0 + 7.7) < farDrop) {
    return hiddenOut();
  }
  var o: RainOut;
  o.uv = v.pos.xy;
  o.life = 0.0;
  let dir = normalize(d.vel);
  let side = sideOf(dir, toP);
  let len = length(d.vel) * EXPOSURE;
  // Drawn width: 1.5× drop diameter + 3 mm (refraction/glare), min 0.8 px at distance; darken when widened
  let pix = 2.0 / max(1.0, frame.screen.y * frame.screen.x);
  let wTrue = d.dia * 0.0015 + 0.003;
  let w = max(wTrue, dist * pix * 0.8);
  let wp = d.p + dir * (len * (v.pos.y - 0.5)) + side * (w * v.pos.x);
  // Streaks within 1.5 m too thick on screen — fade; fade from 70% box half-width
  let near = smoothstep(0.3, 1.5, dist);
  let edge = 1.0 - smoothstep(0.7, 1.0, reach);
  o.a = (wTrue / w) * near * edge;
  o.col = rainLight(toP / max(dist, 1e-3));
  o.clip = frame.viewProj * vec4f(wp, 1.0);
  return o;
}

@fragment fn fs_main(in: RainOut) -> @location(0) vec4f {
  let across = 1.0 - (2.0 * in.uv.x) * (2.0 * in.uv.x);
  let along = sqrt(max(0.0, sin(3.14159 * in.uv.y)));
  return vec4f(in.col, in.a * across * along);
}