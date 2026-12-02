export function ipv4ToNumber(value: string): number | null {
  const parts = value.trim().split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const octets = parts.map(Number);
  if (octets.some((octet) => octet < 0 || octet > 255)) return null;
  return (((octets[0]! << 24) >>> 0) + (octets[1]! << 16) + (octets[2]! << 8) + octets[3]!) >>> 0;
}

export function isValidIpv4Cidr(value: string): boolean {
  const [address, prefix, ...rest] = value.trim().split('/');
  return rest.length === 0 && ipv4ToNumber(address ?? '') !== null
    && prefix !== undefined && /^\d{1,2}$/.test(prefix) && Number(prefix) >= 0 && Number(prefix) <= 32;
}

export function ipv4MatchesCidr(address: string | undefined, cidr: string): boolean {
  const addressNumber = ipv4ToNumber(address ?? '');
  if (addressNumber === null || !isValidIpv4Cidr(cidr)) return false;
  const [network, prefixText] = cidr.trim().split('/');
  const networkNumber = ipv4ToNumber(network ?? '');
  const prefix = Number(prefixText);
  if (networkNumber === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (addressNumber & mask) === (networkNumber & mask);
}

export function isPrivateIpv4(address: string | undefined): boolean {
  return ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']
    .some((cidr) => ipv4MatchesCidr(address, cidr));
}
