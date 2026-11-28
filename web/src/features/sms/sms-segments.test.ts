import { expect, it } from 'vitest';
import { estimateSmsSegments } from './sms-segments';

it('uses GSM-7 septets, including the default alphabet and escaped characters', () => {
  expect(estimateSmsSegments('')).toEqual({ characters: 0, segments: 0 });
  expect(estimateSmsSegments('é'.repeat(160))).toEqual({ characters: 160, segments: 1 });
  expect(estimateSmsSegments('A'.repeat(161))).toEqual({ characters: 161, segments: 2 });
  expect(estimateSmsSegments('€'.repeat(80))).toEqual({ characters: 80, segments: 1 });
  expect(estimateSmsSegments('^'.repeat(153))).toEqual({ characters: 153, segments: 3 });
});

it('uses Unicode units without breaking surrogate pairs across segments', () => {
  expect(estimateSmsSegments('漢'.repeat(70))).toEqual({ characters: 70, segments: 1 });
  expect(estimateSmsSegments('A'.repeat(70) + '漢')).toEqual({ characters: 71, segments: 2 });
  expect(estimateSmsSegments('😃'.repeat(35))).toEqual({ characters: 35, segments: 1 });
  expect(estimateSmsSegments('😃'.repeat(67))).toEqual({ characters: 67, segments: 3 });
});
