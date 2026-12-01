import { RecordHeader } from './RecordHeader';
import { parseIndexSlots } from './parseRecordIndex';
import type { LocatedRecords, RecordDiscovery } from './RecordDiscovery';
import type { RecordLocation } from './RecordLocation';
import type { TrailerLayout } from './TrailerLayout';
import { INDEX_SLOT_SIZE, RECORD_HEADER_SIZE, RecordType, TRAILER_FOOTER_SIZE } from '../constants';
import type { RandomAccessSource } from '../../../ports/RandomAccessSource';
import { ByteRange } from '../../../shared/binary/ByteRange';
import { GyroViewError } from '../../../shared/errors/GyroViewError';

/**
 * Finds every record payload. Newer firmware writes an index record before the footer and pads
 * records to aligned offsets; older firmware writes records back to back, which can only be
 * walked backwards from the footer. The header before the footer tells which case applies.
 *
 * A damaged index degrades rather than failing the whole file: slots whose records lie past the
 * index are dropped, and an index unusable as a whole (a length that is not whole slots, or an
 * index running before the payload) is abandoned for the backward walk. The discovery says which
 * path ran and what it gave up, so a caller warns.
 */
export function locateRecords(
  source: RandomAccessSource,
  layout: TrailerLayout,
): Promise<LocatedRecords> {
  return layout.lastHeader.id === RecordType.Index
    ? locateThroughIndex(source, layout)
    : locateByWalkingBackwards(source, layout);
}

async function locateThroughIndex(
  source: RandomAccessSource,
  layout: TrailerLayout,
): Promise<LocatedRecords> {
  const indexOffset = indexOffsetOf(layout);
  const unusedIndexReason = indexProblemOf(indexOffset, layout);
  return unusedIndexReason === undefined
    ? throughIndex(source, layout, ByteRange.of(indexOffset, layout.lastHeader.payloadSize))
    : locateByWalkingBackwards(source, layout, { reason: unusedIndexReason });
}

function indexOffsetOf(layout: TrailerLayout): number {
  return layout.fileSize - TRAILER_FOOTER_SIZE - RECORD_HEADER_SIZE - layout.lastHeader.payloadSize;
}

/**
 * Why the index cannot be read as it stands, if it cannot: the bytes it claims start before the
 * payload, or its size is not whole slots. Checked before reading, so a damaged size cannot read
 * gigabytes into memory.
 */
function indexProblemOf(indexOffset: number, layout: TrailerLayout): string | undefined {
  const { payloadSize } = layout.lastHeader;
  if (indexOffset < layout.payloadStart) {
    return (
      `the index record (${payloadSize} bytes) starts at ${indexOffset}, ` +
      `before the trailer payload at ${layout.payloadStart}`
    );
  }
  return payloadSize % INDEX_SLOT_SIZE === 0
    ? undefined
    : `the index record is ${payloadSize} bytes, not a whole number of ${INDEX_SLOT_SIZE}-byte slots`;
}

async function throughIndex(
  source: RandomAccessSource,
  layout: TrailerLayout,
  indexRange: ByteRange,
): Promise<LocatedRecords> {
  const slots = parseIndexSlots(
    await source.read(indexRange),
    layout.payloadStart,
    indexRange.offset,
  );
  const discovery: RecordDiscovery = {
    locator: 'index',
    discardedIds: slots.discardedIds,
  };
  return { records: slots.records, discovery };
}

interface WalkFallback {
  /**
   * Why the index was abandoned for the walk.
   */
  readonly reason: string;
}

/**
 * Walks the records backwards from before the footer. A walk that replaces an unusable index
 * starts where the index's payload starts: the index header is read and skipped whole, so the
 * walk meets the last record's header rather than the index's bytes.
 */
async function locateByWalkingBackwards(
  source: RandomAccessSource,
  layout: TrailerLayout,
  fallback?: WalkFallback,
): Promise<LocatedRecords> {
  const chunks = new BackwardChunks(source, layout.payloadStart);
  let recordEnd = await walkStart(layout, fallback, chunks);
  const records: RecordLocation[] = [];
  while (recordEnd > layout.payloadStart) {
    const header = RecordHeader.parse(await chunks.bytesEndingAt(recordEnd, RECORD_HEADER_SIZE));
    const payloadOffset = recordEnd - RECORD_HEADER_SIZE - header.payloadSize;
    ensureRecordFits(payloadOffset, header, layout.payloadStart);
    records.push({
      id: header.id,
      format: header.format,
      payload: ByteRange.of(payloadOffset, header.payloadSize),
    });
    recordEnd = payloadOffset;
  }
  return { records: records.toReversed(), discovery: discoveryOfWalk(fallback) };
}

/**
 * Where the backward walk of the records begins: the footer's start when the trailer carries no
 * index, or, when the walk replaces an unusable index, the index's payload start. The index
 * header is read through the same chunked reader and its declared size skipped whole, so the walk
 * meets the last record's header rather than the index's bytes. A size that would start before
 * the payload is refused as non-contiguous.
 */
async function walkStart(
  layout: TrailerLayout,
  fallback: WalkFallback | undefined,
  chunks: BackwardChunks,
): Promise<number> {
  const footerStart = layout.fileSize - TRAILER_FOOTER_SIZE;
  if (fallback === undefined) return footerStart;
  const header = RecordHeader.parse(await chunks.bytesEndingAt(footerStart, RECORD_HEADER_SIZE));
  const indexStart = footerStart - RECORD_HEADER_SIZE - header.payloadSize;
  ensureRecordFits(indexStart, header, layout.payloadStart);
  return indexStart;
}

/**
 * What the walk found: whether it replaced an index, and why. The walk has no slots to drop.
 */
function discoveryOfWalk(fallback: WalkFallback | undefined): RecordDiscovery {
  return fallback === undefined
    ? { locator: 'walk', discardedIds: [] }
    : { locator: 'walk', discardedIds: [], unusedIndexReason: fallback.reason };
}

/**
 * How much of the trailer one read of the backward walk takes: the headers of the small records
 * near the footer share one, and only a large payload (the gyro record) sends the walk past it.
 */
export const WALK_CHUNK_SIZE = 65_536;

/**
 * Reads the trailer backwards a chunk at a time, so walking a bare trailer costs a round trip
 * per chunk rather than per record, each read being an HTTP request.
 */
class BackwardChunks {
  private chunkStart = 0;
  private chunk: Uint8Array = new Uint8Array();

  public constructor(
    private readonly source: RandomAccessSource,
    private readonly trailerStart: number,
  ) {}

  public async bytesEndingAt(end: number, length: number): Promise<Uint8Array> {
    const start = end - length;
    if (start < this.trailerStart) {
      throw new GyroViewError(
        'invalid-trailer',
        `a record header at ${start} lies before the trailer`,
      );
    }
    const isInChunk = start >= this.chunkStart && end <= this.chunkStart + this.chunk.byteLength;
    if (!isInChunk) await this.readChunkEndingAt(end);
    return this.chunk.subarray(start - this.chunkStart, end - this.chunkStart);
  }

  private async readChunkEndingAt(end: number): Promise<void> {
    this.chunkStart = Math.max(this.trailerStart, end - WALK_CHUNK_SIZE);
    this.chunk = await this.source.read(ByteRange.of(this.chunkStart, end - this.chunkStart));
  }
}

function ensureRecordFits(payloadOffset: number, header: RecordHeader, payloadStart: number): void {
  if (payloadOffset < payloadStart) {
    throw new GyroViewError(
      'invalid-trailer',
      `record ${header.id} (${header.payloadSize} bytes) runs past the trailer start; records are not contiguous`,
    );
  }
}
