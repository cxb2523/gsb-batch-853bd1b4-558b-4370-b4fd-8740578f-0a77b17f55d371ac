import type {Actor,GameSnapshot} from './types';
import {objectiveReachable,insideBombSite} from './objectiveInteraction';
import {isAirborne} from './jump';
import {weaponReady} from './weaponSwitch';

/**
 * Shared hold-to-interact rules for planting and defusing C4.
 *
 * Progress belongs to exactly one living character who, on the current tick,
 * holds the interact key, stands still on the ground, has a ready weapon and
 * remains within range of the objective. Releasing the key, switching person,
 * walking, jumping, switching weapon, firing, leaving range or dying all break
 * the hold: the caller must drop the ownership and zero the progress so the
 * next attempt starts from scratch instead of inheriting a half-filled bar.
 */
export interface HoldContext {
 /** Ids that fed a held interact key on this tick (player + bots). */
 held:ReadonlySet<number>;
 time:number;
 dt:number;
}
function groundedAndStill(a:Actor):boolean {
 return a.health>0&&!a.moving&&!isAirborne(a);
}
/** Planting additionally requires the carrier to stand inside a bomb site. */
export function canPlant(s:GameSnapshot,a:Actor,ctx:HoldContext):boolean {
 if(!ctx.held.has(a.id)||!groundedAndStill(a)||!weaponReady(a))return false;
 if(s.time-a.shotTime<=ctx.dt*.9)return false;
 return a.hasBomb&&s.bomb.status==='carried'&&s.sites.some(site=>insideBombSite(a,site));
}
/** Defusing requires line-of-sight range to the planted bomb. */
export function canDefuse(s:GameSnapshot,a:Actor,ctx:HoldContext):boolean {
 const b=s.bomb;
 if(b.status!=='planted'||!ctx.held.has(a.id)||!groundedAndStill(a)||!weaponReady(a))return false;
 if(s.time-a.shotTime<=ctx.dt*.9)return false;
 return a.faction==='ct'&&objectiveReachable(a,b,2.4);
}
