import { fromBase64Url, toBase64Url } from './pairing';

// Hands the pairing secret to a phone that has never seen it, through a relay
// that must not learn it. Both phones derive the same two-digit number. The
// baby commits to its key before seeing the parent's, so a relay that swaps
// keys has one guess at making the numbers agree, not unlimited tries.
const encoder = new TextEncoder();
const curve = { name: 'ECDH', namedCurve: 'P-256' };

export interface Keys {
  privateKey: CryptoKey;
  publicKey: string;
}
export interface Agreement {
  key: CryptoKey;
  number: string;
}

export async function newKeys(): Promise<Keys> {
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: toBase64Url(new Uint8Array(raw)) };
}

export async function commitment(publicKey: string): Promise<string> {
  return toBase64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64Url(publicKey, 65))),
  );
}

export async function agree(own: Keys, babyKey: string, parentKey: string): Promise<Agreement> {
  const theirs = own.publicKey === babyKey ? parentKey : babyKey;
  if (babyKey === parentKey) throw new Error('Reflected pairing key.');
  const peer = await crypto.subtle.importKey('raw', fromBase64Url(theirs, 65), curve, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, own.privateKey, 256);
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const params = (label: string) => ({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode(`${babyKey}.${parentKey}`),
    info: encoder.encode(label),
  });
  const [key, bits] = await Promise.all([
    crypto.subtle.deriveKey(params('bambicam/handover'), material, { name: 'AES-GCM', length: 256 },
      false, ['encrypt', 'decrypt']),
    crypto.subtle.deriveBits(params('bambicam/number'), material, 32),
  ]);
  return { key, number: String(new DataView(bits).getUint32(0) % 100).padStart(2, '0') };
}

// The key is fresh for every handover and seals exactly one message.
export async function sealSecret({ key }: Agreement, secret: string): Promise<string> {
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(12) }, key, fromBase64Url(secret, 32),
  );
  return toBase64Url(new Uint8Array(sealed));
}

export async function openSecret({ key }: Agreement, sealed: string): Promise<string> {
  const secret = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(12) }, key, fromBase64Url(sealed, 48),
  );
  return toBase64Url(new Uint8Array(secret));
}
