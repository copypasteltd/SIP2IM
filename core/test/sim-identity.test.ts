import {expect,it} from 'vitest';
import {confirmedSimChange} from '../src/devices/sim-identity.js';

const old={subId:7,carrier:'original label',mcc:'460',mnc:'00',state:'ready'};
it('distinguishes a concrete loss, replacement, or newly present card from unknown',()=>{
  expect(confirmedSimChange(old,{subId:null,carrier:null,mcc:null,mnc:null,state:'unknown'})).toBe(false);
  expect(confirmedSimChange(old,{...old,subId:8})).toBe(true);
  expect(confirmedSimChange(old,{...old,state:'absent'})).toBe(true);
  const absent={subId:null,carrier:null,mcc:null,mnc:null,state:'absent'};
  expect(confirmedSimChange(absent,absent)).toBe(false);
  expect(confirmedSimChange(absent,{...old,state:'unknown'})).toBe(false);
  expect(confirmedSimChange(absent,{...old,state:'locked'})).toBe(true);
});

it('does not retire a row for labels or partial network codes but separates two complete home PLMNs',()=>{
  expect(confirmedSimChange(old,{...old,carrier:'renamed label'})).toBe(false);
  expect(confirmedSimChange(old,{...old,carrier:null})).toBe(false);
  expect(confirmedSimChange(old,{...old,mcc:'455',mnc:null})).toBe(false);
  expect(confirmedSimChange(old,{...old,mnc:'1'})).toBe(false);
  expect(confirmedSimChange(old,{...old,mcc:'455',mnc:'01'})).toBe(true);
});
