export type ConnectivityCheckName = 'text' | 'vision' | 'aiLocate';

const CONNECTIVITY_TOKEN = 'connectivityok';

export function matchesConnectivityToken(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalized.includes(CONNECTIVITY_TOKEN);
}

export function isRequiredConnectivityCheck(
  name: ConnectivityCheckName,
): boolean {
  return name !== 'aiLocate';
}
