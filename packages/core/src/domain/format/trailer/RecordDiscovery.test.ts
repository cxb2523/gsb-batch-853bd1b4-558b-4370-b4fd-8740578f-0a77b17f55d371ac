import { describe, expect, it } from 'vitest';

import { recordDiscoveryWarningsOf, type RecordDiscovery } from './RecordDiscovery';
import { RecordType } from '../constants';

describe('recordDiscoveryWarningsOf', () => {
  it('says nothing of an index read cleanly, and of the bare walk older firmware writes', () => {
    expect(recordDiscoveryWarningsOf({ locator: 'index', discardedIds: [] })).toEqual([]);
    expect(recordDiscoveryWarningsOf({ locator: 'walk', discardedIds: [] })).toEqual([]);
  });

  it('names the reason an index was abandoned for the walk', () => {
    const discovery: RecordDiscovery = {
      locator: 'walk',
      discardedIds: [],
      unusedIndexReason: 'the index record is 313 bytes, not a whole number of 10-byte slots',
    };
    expect(recordDiscoveryWarningsOf(discovery)).toEqual([
      'the trailer index could not be used (the index record is 313 bytes, not a whole number of 10-byte slots); records were found by walking their headers',
    ]);
  });

  it('names the ids of the slots damage forced out, and pluralises them', () => {
    const one = recordDiscoveryWarningsOf({
      locator: 'index',
      discardedIds: [RecordType.Gyro],
    });
    expect(one).toEqual(['damaged trailer index slots were dropped for record 0x03']);
    const many = recordDiscoveryWarningsOf({
      locator: 'index',
      discardedIds: [RecordType.Gyro, RecordType.Exposure],
    });
    expect(many).toEqual(['damaged trailer index slots were dropped for records 0x03, 0x04']);
  });

  it('says both when a walk replaced an index and slots were dropped', () => {
    const warnings = recordDiscoveryWarningsOf({
      locator: 'walk',
      discardedIds: [RecordType.Trim],
      unusedIndexReason: 'the index starts before the payload',
    });
    expect(warnings).toHaveLength(2);
  });
});
