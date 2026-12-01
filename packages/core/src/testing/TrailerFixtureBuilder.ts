import { encodeBox } from './encodeBox';
import { BoxType } from '../domain/format/boxes/boxConstants';
import {
  FOOTER_MAGIC_OFFSET,
  FOOTER_TRAILER_SIZE_OFFSET,
  FOOTER_VERSION_OFFSET,
  INDEX_SLOT_FORMAT_OFFSET,
  INDEX_SLOT_ID_OFFSET,
  INDEX_SLOT_OFFSET_OFFSET,
  INDEX_SLOT_SIZE,
  INDEX_SLOT_SIZE_OFFSET,
  RECORD_HEADER_FORMAT_OFFSET,
  RECORD_HEADER_ID_OFFSET,
  RECORD_HEADER_SIZE,
  RECORD_HEADER_SIZE_OFFSET,
  RecordType,
  TRAILER_FOOTER_SIZE,
  TRAILER_MAGIC,
} from '../domain/format/constants';
import { encodeAscii } from './encodeAscii';
import { concatenated } from '../shared/binary/concatenated';

export interface FixtureRecordSpec {
  readonly id: number;
  readonly format?: number;
  readonly payload: Uint8Array;
}

export interface ExpectedRecord {
  readonly id: number;
  readonly format: number;
  readonly offset: number;
  readonly size: number;
}

export interface BuiltTrailerFile {
  readonly bytes: Uint8Array;
  readonly payloadStart: number;
  readonly records: readonly ExpectedRecord[];
  /**
   * Size of the index record, or 0 for the contiguous layout.
   */
  readonly indexSize: number;
}

export interface IndexedLayoutOptions {
  readonly alignment: number;
  /**
   * Newer firmware wraps the whole trailer in an `inst` box whose header precedes the payload.
   */
  readonly wrapInInstBox?: boolean;
  /**
   * Rewrites each index slot after it is built, for a test that damages one slot's offset or size
   * to past what the trailer holds, exercising a degraded read that keeps the other records.
   */
  readonly damageSlot?: (slot: SlotReference, view: DataView) => void;
}

export interface ContiguousIndexOptions {
  /**
   * Bytes appended to the index after its slots, so its real length is no longer a whole number
   * of {@link INDEX_SLOT_SIZE}-byte slots. Its header declares that true length, so the index is
   * refused as malformed while a backward walk that skips the declared bytes still lands on the
   * last record's header and reads every record.
   */
  readonly indexPadding?: number;
}

/**
 * One index slot as a test that damages it sees it: which record it describes and its bytes'
 * offset within the index.
 */
export interface SlotReference {
  readonly id: number;
  readonly indexOffset: number;
}

/**
 * The X5's index holds 31 slots (310 bytes); a camera that writes a record of a higher id holds
 * as many slots as its highest id needs, slot `k` for record `k` (59 on newer cameras).
 */
const SMALLEST_INDEX_SLOT_COUNT = 31;
const TRAILER_VERSION = 3;
const DEFAULT_FORMAT = 0;
const IS_LITTLE_ENDIAN = true;

/**
 * Assembles synthetic Insta360 files for tests: an arbitrary prefix standing in for the MP4,
 * then a trailer in either the indexed layout (records at aligned offsets, index last) or the
 * contiguous layout (records back to back, no index). Encodes with the same named constants the
 * parser reads with, so a layout change cannot leave the two silently agreeing on stale bytes.
 */
export class TrailerFixtureBuilder {
  private prefix: Uint8Array = new Uint8Array();
  private readonly records: FixtureRecordSpec[] = [];

  public withPrefix(bytes: Uint8Array): this {
    this.prefix = bytes;
    return this;
  }

  public addRecord(spec: FixtureRecordSpec): this {
    this.records.push(spec);
    return this;
  }

  public buildContiguous(): BuiltTrailerFile {
    const parts: Uint8Array[] = [];
    const expected: ExpectedRecord[] = [];
    let cursor = this.prefix.byteLength;
    for (const record of this.records) {
      expected.push(this.describe(record, cursor));
      parts.push(record.payload, encodeHeader(record));
      cursor += record.payload.byteLength + RECORD_HEADER_SIZE;
    }
    parts.push(encodeFooter(cursor - this.prefix.byteLength + TRAILER_FOOTER_SIZE));
    return {
      bytes: concatenated([this.prefix, ...parts]),
      payloadStart: this.prefix.byteLength,
      records: expected,
      indexSize: 0,
    };
  }

  public buildIndexed(options: IndexedLayoutOptions): BuiltTrailerFile {
    const payloadStart =
      this.prefix.byteLength + (options.wrapInInstBox ? RECORD_HEADER_SIZE + 2 : 0);
    const parts: Uint8Array[] = [];
    const expected: ExpectedRecord[] = [];
    let cursor = payloadStart;
    for (const record of this.records) {
      const aligned = alignUp(cursor, options.alignment);
      parts.push(new Uint8Array(aligned - cursor), record.payload);
      expected.push(this.describe(record, aligned));
      cursor = aligned + record.payload.byteLength;
    }
    const index = encodeIndex(expected, payloadStart);
    if (options.damageSlot) damageIndex(index, expected, options.damageSlot);
    parts.push(
      index,
      encodeHeader({ id: RecordType.Index, format: DEFAULT_FORMAT, payload: index }),
    );
    cursor += index.byteLength + RECORD_HEADER_SIZE;
    parts.push(encodeFooter(cursor - payloadStart + TRAILER_FOOTER_SIZE));
    const payload = concatenated(parts);
    const trailer = options.wrapInInstBox ? encodeBox(BoxType.Insta360Trailer, payload) : payload;
    return {
      bytes: concatenated([this.prefix, trailer]),
      payloadStart,
      records: expected,
      indexSize: index.byteLength,
    };
  }

  /**
   * Records back to back, each with its header, followed by an index record: the file a camera or
   * bad copy leaves when its index is unusable but its records are whole, which the backward walk
   * then recovers. With padding the index's real length is not whole slots, so it is refused; its
   * header still declares the true length, so the walk skips it whole and meets the last record's
   * header. The index carries no location the records' own headers do not already give, so the
   * walk finds the same records the index would have.
   */
  public buildContiguousWithIndex(options: ContiguousIndexOptions): BuiltTrailerFile {
    const payloadStart = this.prefix.byteLength;
    const parts: Uint8Array[] = [];
    const expected: ExpectedRecord[] = [];
    let cursor = payloadStart;
    for (const record of this.records) {
      expected.push(this.describe(record, cursor));
      parts.push(record.payload, encodeHeader(record));
      cursor += record.payload.byteLength + RECORD_HEADER_SIZE;
    }
    const index = padIndex(encodeIndex(expected, payloadStart), options.indexPadding ?? 0);
    parts.push(index, encodeIndexHeader(index.byteLength));
    cursor += index.byteLength + RECORD_HEADER_SIZE;
    parts.push(encodeFooter(cursor - payloadStart + TRAILER_FOOTER_SIZE));
    return {
      bytes: concatenated([this.prefix, ...parts]),
      payloadStart,
      records: expected,
      indexSize: index.byteLength,
    };
  }

  private describe(record: FixtureRecordSpec, offset: number): ExpectedRecord {
    return {
      id: record.id,
      format: record.format ?? DEFAULT_FORMAT,
      offset,
      size: record.payload.byteLength,
    };
  }
}

function encodeHeader(record: FixtureRecordSpec): Uint8Array {
  const header = new Uint8Array(RECORD_HEADER_SIZE);
  const view = new DataView(header.buffer);
  view.setUint8(RECORD_HEADER_FORMAT_OFFSET, record.format ?? DEFAULT_FORMAT);
  view.setUint8(RECORD_HEADER_ID_OFFSET, record.id);
  view.setUint32(RECORD_HEADER_SIZE_OFFSET, record.payload.byteLength, IS_LITTLE_ENDIAN);
  return header;
}

/**
 * The header that follows the index record's bytes: id 0, the index format, and the size its
 * payload claims.
 */
function encodeIndexHeader(declaredSize: number): Uint8Array {
  const header = new Uint8Array(RECORD_HEADER_SIZE);
  const view = new DataView(header.buffer);
  view.setUint8(RECORD_HEADER_FORMAT_OFFSET, DEFAULT_FORMAT);
  view.setUint8(RECORD_HEADER_ID_OFFSET, RecordType.Index);
  view.setUint32(RECORD_HEADER_SIZE_OFFSET, declaredSize, IS_LITTLE_ENDIAN);
  return header;
}

function encodeFooter(trailerSize: number): Uint8Array {
  const footer = new Uint8Array(TRAILER_FOOTER_SIZE);
  const view = new DataView(footer.buffer);
  view.setUint32(FOOTER_TRAILER_SIZE_OFFSET, trailerSize, IS_LITTLE_ENDIAN);
  view.setUint32(FOOTER_VERSION_OFFSET, TRAILER_VERSION, IS_LITTLE_ENDIAN);
  footer.set(encodeAscii(TRAILER_MAGIC), FOOTER_MAGIC_OFFSET);
  return footer;
}

function encodeIndex(records: readonly ExpectedRecord[], payloadStart: number): Uint8Array {
  const index = new Uint8Array(indexSlotCountOf(records) * INDEX_SLOT_SIZE);
  const view = new DataView(index.buffer);
  for (const record of records) {
    const slot = record.id * INDEX_SLOT_SIZE;
    view.setUint8(slot + INDEX_SLOT_ID_OFFSET, record.id);
    view.setUint8(slot + INDEX_SLOT_FORMAT_OFFSET, record.format);
    view.setUint32(slot + INDEX_SLOT_SIZE_OFFSET, record.size, IS_LITTLE_ENDIAN);
    view.setUint32(slot + INDEX_SLOT_OFFSET_OFFSET, record.offset - payloadStart, IS_LITTLE_ENDIAN);
  }
  return index;
}

function indexSlotCountOf(records: readonly ExpectedRecord[]): number {
  return Math.max(SMALLEST_INDEX_SLOT_COUNT, ...records.map((record) => record.id + 1));
}

function damageIndex(
  index: Uint8Array,
  records: readonly ExpectedRecord[],
  damageSlot: (slot: SlotReference, view: DataView) => void,
): void {
  const view = new DataView(index.buffer);
  for (const record of records) {
    const indexOffset = record.id * INDEX_SLOT_SIZE;
    damageSlot({ id: record.id, indexOffset }, view);
  }
}

function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function padIndex(index: Uint8Array, padding: number): Uint8Array {
  if (padding === 0) return index;
  const padded = new Uint8Array(index.byteLength + padding);
  padded.set(index);
  return padded;
}
