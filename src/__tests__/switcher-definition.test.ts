import { afterEach, describe, expect, it } from 'vitest';
import { StromClient, StromTooOldError, requireSwitcherDefinition } from '../lib/strom.js';
import { MockStrom, OLD_SWITCHER_PROPERTIES } from './mock-strom.js';

let mock: MockStrom;
afterEach(() => mock.close());
const client = async (opts: ConstructorParameters<typeof MockStrom>[0] = {}) => {
  mock = new MockStrom(opts);
  return new StromClient({ url: await mock.listen(), key: undefined });
};

describe('requireSwitcherDefinition over HTTP', () => {
  it('passes on the current definition', async () => {
    await expect(requireSwitcherDefinition(await client(), 2000)).resolves.toBeUndefined();
  });

  it('refuses the definition of the build before the two-bus switcher, naming all three properties', async () => {
    const err = await requireSwitcherDefinition(await client({ switcherProperties: OLD_SWITCHER_PROPERTIES }), 2000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StromTooOldError);
    expect((err as Error).message).toContain('buses, strip_sets, audio');
  });
});
