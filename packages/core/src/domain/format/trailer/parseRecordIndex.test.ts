import { describe, expect, it } from 'vitest';

import { parseRecordIndex, parseIndexSlots } from './parseRecordIndex';
import {
  INDEX_SLOT_FORMAT_OFFSET,
  INDEX_SLOT_ID_OFFSET,
  INDEX_SLOT_OFFSET_OFFSET,
  INDEX_SLOT_SIZE,
  INDEX_SLOT_SIZE_OFFSET,
  RecordType,
} from '../constants';
import { captureError } from '../../../../test/support/errors';
import { loadFixture, loadManifest } from '../../../../test/support/fixtures';

const manifest = loadManifest();

describe('parseRecordIndex', () => {
  it.each(['office', 'sailing'] as const)('locates every record of the %s recording', (sample) => {
    const entry = manifest[sample];
    const indexBytes = loadFixture(`x5/${sample}/footer-with-index.bin`).subarray(
      0,
      entry.indexSize,
    );

    const records = parseRecordIndex(indexBytes, entry.payloadStart);

    const located = Object.fromEntries(
      records.map((record) => [
        String(record.id),
        { format: record.format, size: record.payload.length, offset: record.payload.offset },
      ]),
    );
    const expected = Object.fromEntries(
      Object.entries(entry.records).map(([id, record]) => [
        id,
        { format: record.format, size: record.size, offset: record.offset },
      ]),
    );
    expect(located).toEqual(expected);
  });

  it('skips empty slots', () => {
    expect(parseRecordIndex(new Uint8Array(30), 1000)).toEqual([]);
  });

  it('rejects an index whose size is not a whole number of slots', () => {
    expect(captureError(() => parseRecordIndex(new Uint8Array(25), 0))).toMatchObject({
      code: 'invalid-trailer',
    });
  });
});

const PAYLOAD_START = 1000;
const INDEX_START = 2000;
const IS_LITTLE_ENDIAN = true;

interface SlotFields {
  readonly id: number;
  readonly offset: number;
  readonly size: number;
  readonly format?: number;
}

function slot({ id, offset, size, format = 0 }: SlotFields): Uint8Array {
  const bytes = new Uint8Array(INDEX_SLOT_SIZE);
  const view = new DataView(bytes.buffer);
  view.setUint8(INDEX_SLOT_ID_OFFSET, id);
  view.setUint8(INDEX_SLOT_FORMAT_OFFSET, format);
  view.setUint32(INDEX_SLOT_SIZE_OFFSET, size, IS_LITTLE_ENDIAN);
  view.setUint32(INDEX_SLOT_OFFSET_OFFSET, offset, IS_LITTLE_ENDIAN);
  return bytes;
}

function indexOf(...slots: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(slots.length * INDEX_SLOT_SIZE);
  for (const [index, slotBytes] of slots.entries()) {
    bytes.set(slotBytes, index * INDEX_SLOT_SIZE);
  }
  return bytes;
}

describe('parseIndexSlots', () => {
  it('keeps records inside the trailer and drops the ones running past the index', () => {
    const bytes = indexOf(
      slot({ id: RecordType.Gyro, offset: 0, size: 100 }),
      slot({ id: RecordType.Exposure, offset: 400, size: 50 }),
      slot({ id: RecordType.Info, offset: INDEX_START - PAYLOAD_START - 10, size: 20 }),
    );
    const { records, discardedIds } = parseIndexSlots(bytes, PAYLOAD_START, INDEX_START);
    expect(records.map((record) => record.id)).toEqual([RecordType.Gyro, RecordType.Exposure]);
    expect(discardedIds).toEqual([RecordType.Info]);
  });

  it('names a slot whose record points past the end of the file', () => {
    const bytes = indexOf(slot({ id: RecordType.Gyro, offset: 1_000_000, size: 100 }));
    const { records, discardedIds } = parseIndexSlots(bytes, PAYLOAD_START, INDEX_START);
    expect(records).toEqual([]);
    expect(discardedIds).toEqual([RecordType.Gyro]);
  });

  it('reads every slot when the index is intact', () => {
    const bytes = indexOf(
      slot({ id: RecordType.Info, offset: 0, size: 10 }),
      slot({ id: RecordType.Gyro, offset: 10, size: 100 }),
    );
    const { records, discardedIds } = parseIndexSlots(bytes, PAYLOAD_START, INDEX_START);
    expect(records.map((record) => record.id)).toEqual([RecordType.Info, RecordType.Gyro]);
    expect(discardedIds).toEqual([]);
  });

  it('refuses an index whose length is not whole slots', () => {
    expect(captureError(() => parseIndexSlots(new Uint8Array(25), 0, 100))).toMatchObject({
      code: 'invalid-trailer',
    });
  });
});
