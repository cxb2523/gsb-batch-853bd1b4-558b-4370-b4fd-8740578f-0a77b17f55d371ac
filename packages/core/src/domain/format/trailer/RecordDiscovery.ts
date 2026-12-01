import type { RecordLocation } from './RecordLocation';

/**
 * How a trailer's record table was found (docs/GLOSSARY.md, "Record locator"): through the slots
 * of the index record, or by walking the record headers backwards when the index cannot be used.
 */
export type RecordLocator = 'index' | 'walk';

/**
 * What locating the records took, so a caller can tell a clean read from one the file's damage
 * forced: which locator ran, which index slots it dropped, and why an index it carries was
 * abandoned for the walk.
 */
export interface RecordDiscovery {
  readonly locator: RecordLocator;
  /**
   * Ids of the index slots dropped because the record they point at lies outside the trailer.
   * Empty when every slot was usable, and on the walk path.
   */
  readonly discardedIds: readonly number[];
  /**
   * Why the index was not used, when the file carries one; undefined when the slots were read,
   * and when the trailer has no index at all (the layout older firmware writes).
   */
  readonly unusedIndexReason?: string;
}

/**
 * The records a locator found, with how it found them.
 */
export interface LocatedRecords {
  readonly records: readonly RecordLocation[];
  readonly discovery: RecordDiscovery;
}

/**
 * What locating the records worked around, in words for a warning: nothing when the index read
 * cleanly. Damage the reader recovers from still leaves a note, since the records it dropped are
 * absent from playback.
 */
export function recordDiscoveryWarningsOf(discovery: RecordDiscovery): readonly string[] {
  const { discardedIds, unusedIndexReason } = discovery;
  return [
    ...(unusedIndexReason === undefined
      ? []
      : [
          `the trailer index could not be used (${unusedIndexReason}); records were found by walking their headers`,
        ]),
    ...(discardedIds.length === 0
      ? []
      : [
          `damaged trailer index slots were dropped for record${discardedIds.length === 1 ? '' : 's'} ${formatIds(discardedIds)}`,
        ]),
  ];
}

const HEX_RADIX = 16;
const HEX_DIGITS = 2;

function formatIds(ids: readonly number[]): string {
  return ids.map((id) => `0x${id.toString(HEX_RADIX).padStart(HEX_DIGITS, '0')}`).join(', ');
}
