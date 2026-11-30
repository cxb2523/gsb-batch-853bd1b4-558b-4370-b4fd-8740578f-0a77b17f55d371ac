
@fragment fn fs_main(in: V) -> @location(0) vec4f {
  let p = sky.invViewRot * vec4f(in.ndc, 1.0, 1.0);
  return vec4f(skyColor(p.xyz, 1.0), 1.0);
}
