/**
 * Sky dome WGSL plus environment cube capture / GGX prefilter
 * (replaces three's PMREMGenerator).
 */

import noise2Wgsl from './wgsl/sky/noise2.wgsl?raw';
import horizonWgsl from './wgsl/sky/horizon.wgsl?raw';
import commonUniformsWgsl from './wgsl/sky/common-uniforms.wgsl?raw';
import commonWgsl from './wgsl/sky/common.wgsl?raw';
import domeWgsl from './wgsl/sky/dome.wgsl?raw';
import envWgsl from './wgsl/sky/env.wgsl?raw';
import prefilterWgsl from './wgsl/sky/prefilter.wgsl?raw';

/** chunks/noise2.glsl: value noise and fbm (caller declares tNoise / noiseSamp, 256² repeat sampling). */
export const NOISE2_WGSL = noise2Wgsl;

/** chunks/sky-horizon.glsl: horizon color (shared by sky and post volumetrics). */
export const SKY_HORIZON_WGSL = horizonWgsl;

/** Matches sky.ts writes one-to-one (192 bytes, SKY_BYTES). */
const SKY_COMMON = commonUniformsWgsl + NOISE2_WGSL + '\n' + SKY_HORIZON_WGSL + commonWgsl;

/** Main-pass sky: fullscreen triangle, depth 1 (visible only where nothing was drawn). */
export const SKY_SHADER = SKY_COMMON + domeWgsl;

/** One cubemap face: invViewRot holds clip → direction for this face; env always 1. */
export const SKY_ENV_SHADER = SKY_COMMON + envWgsl;

/**
 * GGX prefilter: convolve source cubemap by roughness into one face/level of the target.
 * Direction convention matches cubeFaceDir (WebGPU faces: +X −X +Y −Y +Z −Z).
 */
export const PREFILTER_SHADER = prefilterWgsl;
