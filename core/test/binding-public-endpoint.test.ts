import { expect, it } from 'vitest';
import { publicEndpoint } from '../src/http/binding-routes.js';

it('derives the device-facing host and port from public_host', () => {
  expect(publicEndpoint('sip.mwm.mom')).toEqual({ host: 'sip.mwm.mom', port: '80' });
  expect(publicEndpoint('192.168.196.204:47863')).toEqual({ host: '192.168.196.204', port: '47863' });
  for (const bad of ['http://sip.mwm.mom', 'sip.mwm.mom/path', 'host:0', 'host:70000', '']) {
    expect(() => publicEndpoint(bad)).toThrow('Invalid public_host');
  }
});
