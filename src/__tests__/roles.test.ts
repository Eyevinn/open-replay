import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { otherSide, readOnAir, resolveRoles, resolveScreen, screenIdOfSide, screenOfId, screenOfSide, sideOfScreen } from '../lib/roles.js';

describe('screen to group (ADR-0019)', () => {
  it('maps the PGM screen to the group on air and the PRV screen to the other', () => {
    expect(resolveScreen('rs-1', 'a')).toEqual({ base: 'rs-1', screen: 'pgm', side: 'a', groupId: 'rs-1', onAir: 'a' });
    expect(resolveScreen('rs-1-prv', 'a')).toEqual({ base: 'rs-1', screen: 'prv', side: 'b', groupId: 'rs-1-prv', onAir: 'a' });
  });
  it('swaps them when group b is on air', () => {
    expect(resolveScreen('rs-1', 'b')).toMatchObject({ screen: 'pgm', side: 'b', groupId: 'rs-1-prv' });
    expect(resolveScreen('rs-1-prv', 'b')).toMatchObject({ screen: 'prv', side: 'a', groupId: 'rs-1' });
  });
  it('is its own inverse: the screen a group is on maps back to that group', () => {
    for (const onAir of ['a', 'b'] as const) {
      for (const side of ['a', 'b'] as const) {
        const screenId = screenIdOfSide('rs-1', side, onAir);
        expect(resolveScreen(screenId, onAir).side).toBe(side);
        expect(sideOfScreen(screenOfSide(side, onAir), onAir)).toBe(side);
      }
    }
  });
  it('reads the screen from the id, and the other side', () => {
    expect(screenOfId('rs-1')).toBe('pgm');
    expect(screenOfId('rs-1-prv')).toBe('prv');
    expect(otherSide('a')).toBe('b');
    expect(otherSide('b')).toBe('a');
  });
  it('a Take swaps the roles and nothing else: both screens move to the other group', () => {
    const before = [resolveScreen('x', 'a').side, resolveScreen('x-prv', 'a').side];
    const after = [resolveScreen('x', otherSide('a')).side, resolveScreen('x-prv', otherSide('a')).side];
    expect(before).toEqual(['a', 'b']);
    expect(after).toEqual(['b', 'a']);
  });
});

describe('readOnAir', () => {
  const dbWith = (get: (id: string) => Promise<unknown>) => ({ docs: { get } }) as unknown as Db;
  it('reads the replay set\'s field, from either screen id', async () => {
    const db = dbWith(async (id) => (id === 'rs-1' ? { _id: id, type: 'replay-set', onAir: 'b' } : Promise.reject(new Error('no'))));
    expect(await readOnAir(db, 'rs-1')).toBe('b');
    expect(await resolveRoles(db, 'rs-1-prv')).toMatchObject({ side: 'a', onAir: 'b' });
  });
  it('is a for no database, no document, another kind of document or a set from before the field', async () => {
    expect(await readOnAir(undefined, 'rs-1')).toBe('a');
    expect(await readOnAir(dbWith(async () => { throw new Error('404'); }), 'rs-1')).toBe('a');
    expect(await readOnAir(dbWith(async () => ({ type: 'clip', onAir: 'b' })), 'rs-1')).toBe('a');
    expect(await readOnAir(dbWith(async () => ({ type: 'replay-set' })), 'rs-1')).toBe('a');
  });
});
