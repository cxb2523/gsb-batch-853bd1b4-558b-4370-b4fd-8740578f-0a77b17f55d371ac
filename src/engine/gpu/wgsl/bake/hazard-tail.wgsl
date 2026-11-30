
var s = fract((uv.x + uv.y) * 5.0);
var yel = smoothstep(0.244, 0.256, abs(s - 0.5) + (fbm(uv, vec2f(80.0), 2, 41.0) - 0.5) * 0.02);
var pc = mix(L(0.1, 0.1, 0.11), L(0.86, 0.66, 0.1), yel);
emit(nt + pc * ta, 1.0, h, ao, r, m);
}