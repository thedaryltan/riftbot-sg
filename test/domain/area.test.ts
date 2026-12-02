import { describe, test, expect } from 'vitest';
import { classifyCountry, inArea } from '../../src/domain/area.js';

const e = (address: string | null, city: string | null, lat: number | null = null, lng: number | null = null) => ({ address, city, lat, lng });

describe('classifyCountry', () => {
  test('countryCode wins over address', () => {
    expect(classifyCountry(e('1 Orchard, Singapore 238801', null), 'MY')).toBe('MY');
    expect(classifyCountry(e('Batam', null), 'SG')).toBe('SG');
  });
  test('Batam address → ID, Johor → MY, Singapore postal → SG', () => {
    expect(classifyCountry(e('Jl. Raja Ali Haji, Batam Centre', 'Batam'))).toBe('ID');
    expect(classifyCountry(e('Jalan Skudai, Johor Bahru', null))).toBe('MY');
    expect(classifyCountry(e('Kepulauan Riau 29461', null))).toBe('ID');
    expect(classifyCountry(e('1 Bukit Timah Rd, Singapore 229899', null))).toBe('SG');
    expect(classifyCountry(e(null, 'Singapura'))).toBe('SG');
  });
  test('unknown inside bbox → SG, outside → null', () => {
    expect(classifyCountry(e('somewhere', null, 1.3521, 103.8198))).toBe('SG');
    expect(classifyCountry(e(null, null, 1.4927, 103.74))).toBeNull();
    expect(classifyCountry(e(null, null, 1.3, 105))).toBeNull();
    expect(classifyCountry(e(null, null))).toBeNull();
  });
  test('unrecognised countryCode falls through to address', () => {
    expect(classifyCountry(e('Singapore', null), 'US')).toBe('SG');
  });
});

describe('inArea', () => {
  test('SG area: SG and null only', () => {
    expect(inArea('SG', 'SG')).toBe(true);
    expect(inArea(null, 'SG')).toBe(true);
    expect(inArea('MY', 'SG')).toBe(false);
  });
  test('SG_MY adds MY', () => {
    expect(inArea('MY', 'SG_MY')).toBe(true);
    expect(inArea(null, 'SG_MY')).toBe(true);
  });
  test('excludes ID (and OTHER) always', () => {
    expect(inArea('ID', 'SG')).toBe(false);
    expect(inArea('ID', 'SG_MY')).toBe(false);
    expect(inArea('OTHER', 'SG_MY')).toBe(false);
  });
});
