# Biquad sweep: per-call filter state and pristine warm-up

## Context

`biquadFilterSweep` (`src/engine/systems/fx-synth/dsp.ts`) is the time-varying two-pole filter behind every procedurally synthesised gunshot, footstep, rain bed and radio hiss. When a buffer is a loop, callers pass `passes > 1` so the filter runs over the material more than once and the loop point lands in steady state instead of a cold-start transient.

The implementation kept its delay state (`z1`, `z2`) in module-level variables (`sweepZ1`, `sweepZ2`) and, on every warm-up pass, filtered the same buffer it had written the previous pass. Both choices make results depend on history the caller did not ask for: state left by one sweep can bleed into the next, and warm-up reads a buffer that an earlier pass already overwrote.

## Thinking and evaluation

- **Keep module state, reset it at entry.** Fixes the leak but leaves a global that any future caller can corrupt again; two generators rendering interleaved (the music bed renders channels in turn) would still share it.
- **Move state to a file-scope class/closure.** Unnecessary API churn; the function is a pure per-call primitive.
- **Localise state and snapshot the input (chosen).** The filter state lives in the function body, starting from silence each call. For `passes > 1`, the untouched input is copied once (`Float32Array.from`), every pass reads that snapshot, and only the final pass writes back into `buf`. Between passes the state still carries over on purpose, so the last pass starts with the steady-state state the loop would have at its wrap point — that is what removes the seam.

Single-pass calls keep the zero-copy path (no snapshot) so the hot path is unchanged.

## Approach

- Removed `sweepZ1` / `sweepZ2`; `z1`/`z2` are local to the call and reset to 0 on entry.
- Normalised `passes` to a positive integer (`Number.isFinite ? max(1, floor) : 1`) so a stray `0`/`NaN` cannot skip processing or produce an undefined last pass.
- For `passes > 1`, snapshot the input before the first pass and read only from the snapshot; the final pass writes into the original buffer.
- Export name and signature are unchanged; no caller or generator needed editing.

## Problems and fixes

- **Cross-call leakage.** A previous sweep's leftover state could shift the first samples of an unrelated clip. Fixed by localising the state (no module variable survives the call).
- **Unstable warm-up / loop seam.** Warm-up passes were reading the buffer they had overwritten, so later passes filtered already-filtered material. Fixed by reading a pristine snapshot for every pass; once the state has settled, the loop head and tail carry the same energy and the wrap produces no step.

## Verification

- `pnpm vitest run` (via a standalone config, because this snapshot has no `build/` directory — see Leftovers): 561 tests pass, including four new cases in `fx-synth.test.ts`:
  - consecutive unrelated sweeps produce identical output regardless of what ran between them;
  - repeated identical calls are sample-for-sample equal with unrelated sweeps interleaved;
  - extra warm-up passes change only the start, never the converged steady-state samples (proves they read pristine input);
  - after warm-up the first and last 50 ms windows of a high-Q periodic loop differ in RMS energy by < 15%, whereas a single cold pass differs by > 1.5×.
- Mutation checks: re-introducing module-level state fails the isolation/loop tests; removing the snapshot and writing every pass fails the pristine-input and seam tests.
- Bit-exact baseline hashes for `rifle_shot`, `step_concrete`, `explosion`, `music_signal`, `ir_outdoor` are unchanged (single-pass calls take the identical code path).

## Leftovers

- This evaluation snapshot is missing the `build/` directory that `vite.config.ts` imports (`./build/chunks`, `./build/license-notices`, `./build/service-worker`), so `pnpm test` and `pnpm typecheck` cannot load the project config here. Tests were run with an equivalent standalone vitest config; `tsc` was run directly on the two changed files and passed under the project's strict flags. Upstream, restore `build/` and re-run `pnpm test` / `pnpm typecheck`.
- The looped bank entries (`music_pulse`, `music_perc`, `music_signal`, `wind`) still have inherent per-buffer content differences at the loop point (rhythmic onsets, envelope shapes) that this filter fix cannot equalise; only seams caused by filter state are removed.
