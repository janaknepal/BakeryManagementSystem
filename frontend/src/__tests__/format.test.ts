import { describe, expect, it } from 'vitest';
import { fromMinor, money, qty, titleCase, toMinor } from '../lib/format';

describe('money parsing and formatting', () => {
  it('parses typed rupee amounts into paisa', () => {
    expect(toMinor('120')).toBe(12000);
    expect(toMinor('1,250.5')).toBe(125050);
    expect(toMinor('0.01')).toBe(1);
    expect(toMinor(' 99.99 ')).toBe(9999);
  });
  it('rejects malformed or negative amounts', () => {
    for (const bad of ['', 'abc', '-5', '1.234', '1e3', '12.3.4']) expect(Number.isNaN(toMinor(bad))).toBe(true);
  });
  it('formats paisa with two decimals', () => {
    expect(money(125050)).toMatch(/1,250\.50$/);
    expect(money(null)).toMatch(/0\.00$/);
    expect(fromMinor(5)).toBe('0.05');
  });
});

describe('quantities', () => {
  it('uses kg / L above 1000 and pieces otherwise', () => {
    expect(qty(2500, 'GRAM')).toBe('2.5 kg');
    expect(qty(750, 'GRAM')).toBe('750 g');
    expect(qty(1500, 'ML')).toBe('1.5 L');
    expect(qty(12, 'PCS')).toBe('12 pcs');
  });
  it('title-cases enum values', () => {
    expect(titleCase('BANK_TRANSFER')).toBe('Bank Transfer');
  });
});
