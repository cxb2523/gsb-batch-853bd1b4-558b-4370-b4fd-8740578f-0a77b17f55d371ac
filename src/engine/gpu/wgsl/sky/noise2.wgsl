
fn n2(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return textureSampleLevel(tNoise, noiseSamp, (i + f + 0.5) / 256.0, 0.0).r;
}
const FBM_M = mat2x2f(1.6, 1.2, -1.2, 1.6);
fn fbm5(p0: vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 5; i++) { s += a * n2(p); p = FBM_M * p + 17.3; a *= 0.5; }
  return s / 0.96875;
}
fn fbm3(p0: vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 3; i++) { s += a * n2(p); p = FBM_M * p + 17.3; a *= 0.5; }
  return s / 0.875;
}
