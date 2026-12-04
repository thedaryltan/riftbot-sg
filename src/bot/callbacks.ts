export const ROUTES = ['home', 'f', 'fs', 'r', 'e', 'ep', 'pl', 'st', 'sts', 'me', 'w', 'wa', 's', 'ss', 'ai', 'adm', 'fu', 'nb', 'cal', 'j', 'ja'] as const;

const MAX_BYTES = 64;

/** `route:arg1:arg2`. Throws when an element contains ':' or the result exceeds 64 bytes. */
export function encodeCb(route: string, ...args: (string | number)[]): string {
  const parts = [route, ...args.map(String)];
  if (parts.some((p) => p.includes(':'))) throw new Error('callback element contains ":"');
  const s = parts.join(':');
  if (Buffer.byteLength(s) > MAX_BYTES) throw new Error(`callback data exceeds ${MAX_BYTES} bytes: ${s}`);
  return s;
}

export function decodeCb(s: string): { route: string; args: string[] } {
  const [route = '', ...args] = s.split(':');
  return { route, args };
}
