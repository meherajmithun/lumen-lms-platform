import path from 'node:path';
import { mkdir, stat } from 'node:fs/promises';

export const proofDirectory = path.resolve(process.cwd(), 'public/uploads/payment-proofs');
const mimeByExtension: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
};

export function proofName(value: unknown, studentId: number): string | null {
  if (typeof value !== 'string') return null;
  const match = /^proof:([1-9]\d*-[0-9a-f-]{36}\.(jpg|png|webp|gif|avif|heic|heif))$/.exec(value);
  return match && match[1].startsWith(`${studentId}-`) ? match[1] : null;
}

export function proofMime(name: string): string | null {
  return mimeByExtension[name.split('.').pop() ?? ''] ?? null;
}

export function extensionForMime(mime: string): string | null {
  return Object.entries(mimeByExtension).find(([, value]) => value === mime)?.[0] ?? null;
}

export async function existingProof(name: string): Promise<string | null> {
  const file = path.join(proofDirectory, name);
  try {
    return (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

export async function ensureProofDirectory(): Promise<void> {
  await mkdir(proofDirectory, { recursive: true });
}
