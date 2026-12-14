import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export function dropCrypto(secret: string) {
  const key = hkdfSync('sha256', secret, 'Postern', 'v1/drop storage', 32);
  return {
    seal(value: unknown, context: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context));
      return Buffer.concat([iv, cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()])
        .toString('base64');
    },
    open<T>(value: string, context: string): T {
      const bytes = Buffer.from(value, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(context));
      cipher.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8'));
    }
  };
}
