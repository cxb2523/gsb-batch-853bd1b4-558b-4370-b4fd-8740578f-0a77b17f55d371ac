import type { RecordLocation } from './RecordLocation';
import {
  INDEX_SLOT_FORMAT_OFFSET,
  INDEX_SLOT_ID_OFFSET,
  INDEX_SLOT_OFFSET_OFFSET,
  INDEX_SLOT_SIZE,
  INDEX_SLOT_SIZE_OFFSET,
} from '../constants';
import { ByteRange } from '../../../shared/binary/ByteRange';
import { ByteReader } from '../../../shared/binary/ByteReader';
import { GyroViewError } from '../../../shared/errors/GyroViewError';

/**
 * The records an index's usable slots point at, and the ids of the slots left out.
 */
export interface IndexSlots {
  readonly records: readonly RecordLocation[];
  /**
   * Ids of the slots dropped as damaged: the record they describe runs past the index's own
   * start, into the footer or beyond the file.
   */
  readonly discardedIds: readonly number[];
}

/**
 * Parses the index record (id 0) into record locations, without checking them against the
 * trailer. Slot offsets are relative to the trailer payload start, so the caller supplies that
 * absolute position. Throws when the bytes are not a whole number of slots.
 */
export function parseRecordIndex(
  bytes: Uint8Array,
  payloadStart: number,
): readonly RecordLocation[] {
  ensureIndexLength(bytes);
  return [...slotsOf(new ByteReader(bytes), payloadStart)];
}

/**
 * The index's usable slots: a slot whose record runs past the index's own start is dropped and
 * its id reported, so one damaged slot cannot cost the caller every other record. Offsets are
 * counted from the payload start, so only a record's end can stray.
 */
export function parseIndexSlots(
  bytes: Uint8Array,
  payloadStart: number,
  indexStart: number,
): IndexSlots {
  ensureIndexLength(bytes);
  const reader = new ByteReader(bytes);
  const records: RecordLocation[] = [];
  const discardedIds: number[] = [];
  for (const slot of slotsOf(reader, payloadStart)) {
    if (slot.payload.end > indexStart) discardedIds.push(slot.id);
    else records.push(slot);
  }
  return { records, discardedIds };
}

/**
 * Refuses bytes that cannot be an index at all: their length is not a whole number of slots.
 */
export function ensureIndexLength(bytes: Uint8Array): void {
  if (bytes.byteLength % INDEX_SLOT_SIZE !== 0) {
    throw new GyroViewError(
      'invalid-trailer',
      `index size ${bytes.byteLength} is not a multiple of ${INDEX_SLOT_SIZE}`,
    );
  }
}

function* slotsOf(reader: ByteReader, payloadStart: number): Generator<RecordLocation> {
  for (let slotOffset = 0; slotOffset < reader.length; slotOffset += INDEX_SLOT_SIZE) {
    const slot = slotAt(reader, slotOffset, payloadStart);
    if (slot !== undefined) yield slot;
  }
}

function slotAt(
  reader: ByteReader,
  slotOffset: number,
  payloadStart: number,
): RecordLocation | undefined {
  const size = reader.uint32LeAt(slotOffset + INDEX_SLOT_SIZE_OFFSET);
  const isEmptySlot = size === 0;
  return isEmptySlot
    ? undefined
    : {
        id: reader.uint8At(slotOffset + INDEX_SLOT_ID_OFFSET),
        format: reader.uint8At(slotOffset + INDEX_SLOT_FORMAT_OFFSET),
        payload: ByteRange.of(
          payloadStart + reader.uint32LeAt(slotOffset + INDEX_SLOT_OFFSET_OFFSET),
          size,
        ),
      };
}
