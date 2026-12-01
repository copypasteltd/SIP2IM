import net from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { AmiClient, amiAddress } from '../src/sip/ami.js';

let server: net.Server | undefined;
afterEach(() => new Promise<void>(r => server ? server.close(() => r()) : r()));

it('logs in, reports readiness, parses events and sends actions', async () => {
  const received: string[] = [];
  server = net.createServer(sock => {
    sock.on('data', d => {
      received.push(String(d));
      if (String(d).includes('Action: Login')) sock.write('Asterisk Call Manager/7.0\r\nResponse: Success\r\nMessage: Authentication accepted\r\n\r\nEvent: ContactStatus\r\nAOR: 1001\r\nURI: sip:1001@127.0.0.1:5\r\nContactStatus: Created\r\nEndpointName: 1001\r\n\r\n');
    });
  });
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', () => r()));
  const events: Record<string, string>[] = [];
  let ready = 0;
  const ami = new AmiClient({ port: (server.address() as net.AddressInfo).port, user: 'u', password: 'p', onEvent: e => events.push(e), onReady: () => { ready++; ami.send({ Action: 'PJSIPShowContacts' }); } });
  ami.start();
  await new Promise(r => setTimeout(r, 300));
  ami.stop();
  expect(ready).toBe(1);
  expect(events).toEqual([{ Event: 'ContactStatus', AOR: '1001', URI: 'sip:1001@127.0.0.1:5', ContactStatus: 'Created', EndpointName: '1001' }]);
  expect(received.join('')).toContain('Action: PJSIPShowContacts');
  expect(amiAddress('IPV4/UDP/203.0.113.7/5060')).toEqual({ ip: '203.0.113.7', port: 5060 });
});
