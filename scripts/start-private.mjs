// Start the existing authenticated web app on the laptop's private Tailscale address.
import { execFileSync } from 'node:child_process';
import { isIPv4 } from 'node:net';

try {
  const address = execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8', timeout: 5000 }).trim();
  const [first, second] = address.split('.').map(Number);
  if (!isIPv4(address) || first !== 100 || second < 64 || second > 127) throw new Error('Expected a Tailscale IPv4 address');
  process.env.CHATTERBOX_HOST = address;
  process.env.STUN_PORT = '0';
  console.log(`Private chat address: http://${address}:${process.env.PORT || 3000}`);
  await import('../server.js');
} catch (error) {
  console.error('Private chat startup failed. Connect Tailscale on this laptop and check its CLI is available.', error.message);
  process.exitCode = 1;
}
