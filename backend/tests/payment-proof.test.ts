import { describe, expect, it, vi } from 'vitest';
import privatePaymentProofs from '../src/middlewares/private-payment-proofs';
import { extensionForMime, proofName } from '../src/utils/payment-proof';

describe('payment proof access', () => {
  it('accepts only a proof uploaded for the submitting student', () => {
    const token = 'proof:42-123e4567-e89b-42d3-a456-426614174000.png';
    expect(proofName(token, 42)).toBe('42-123e4567-e89b-42d3-a456-426614174000.png');
    expect(proofName(token, 43)).toBeNull();
    expect(proofName('https://example.com/uploads/image.png', 42)).toBeNull();
    expect(extensionForMime('text/html')).toBeNull();
  });

  it.each([
    '/uploads/payment-proofs/42-image.png',
    '/uploads/payment-proofs%2F42-image.png',
    '/uploads/other/../payment-proofs/42-image.png',
  ])('blocks a direct request for %s', async (pathname) => {
    const next = vi.fn();
    const ctx = { path: pathname, status: 200 };
    await privatePaymentProofs({}, {} as never)(ctx, next);
    expect(ctx.status).toBe(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows ordinary uploads', async () => {
    const next = vi.fn();
    await privatePaymentProofs({}, {} as never)({ path: '/uploads/course.png', status: 200 }, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
