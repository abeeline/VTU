import { describe, expect, it } from 'vitest';
import {
  isRequiredConnectivityCheck,
  matchesConnectivityToken,
} from './connectivity-policy';

describe('connectivity verification policy', () => {
  it('accepts harmless formatting differences in the text probe', () => {
    expect(matchesConnectivityToken('CONNECTIVITY_OK')).toBe(true);
    expect(matchesConnectivityToken('Connectivity ok.')).toBe(true);
    expect(matchesConnectivityToken('Result: `connectivity-ok`')).toBe(true);
    expect(matchesConnectivityToken('The model is available.')).toBe(false);
  });

  it('treats coordinate localization as a compatibility check', () => {
    expect(isRequiredConnectivityCheck('text')).toBe(true);
    expect(isRequiredConnectivityCheck('vision')).toBe(true);
    expect(isRequiredConnectivityCheck('aiLocate')).toBe(false);
  });
});
