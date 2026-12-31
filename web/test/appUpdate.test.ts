import { describe, it, expect } from 'vitest';
import { needsReinstall, newer } from '../src/appUpdate';

describe('Android app update notice', () => {
  it('asks for a reinstall only from apps signed with the old throwaway keys', () => {
    for (const v of ['0.4.0', '1.0.5', '1.0.7']) expect(needsReinstall(v)).toBe(true);
    for (const v of ['1.0.8', '1.0.9', '1.0.10', '1.1.0', '2.0.0']) expect(needsReinstall(v)).toBe(false);
  });
  it('compares versions by number', () => {
    expect(newer('1.0.10', '1.0.9')).toBe(true);
    expect(newer('1.0.8', '1.0.8')).toBe(false);
  });
});
