import { beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({ strapi: null as unknown }));
vi.mock('@strapi/strapi', () => ({
  factories: { createCoreController: (_uid: string, factory: (input: unknown) => unknown) =>
    factory({ strapi: holder.strapi }) },
}));

type ReviewController = { review: (ctx: unknown) => Promise<unknown> };

describe('enrollment application review', () => {
  beforeEach(() => vi.resetModules());

  async function setup(failSecondCourse = false) {
    const events: string[] = [];
    const app = {
      status: 'pending', student: { id: 42 },
      courseIds: ['course-a', 'course-b'], courseSummary: [{ title: 'A' }, { title: 'B' }],
    };
    let createCount = 0;
    const strapi = {
      db: {
        transaction: async (callback: (input: unknown) => Promise<unknown>) => {
          events.push('transaction-start');
          const trx = (_table: string) => ({ where: () => ({ forUpdate: () => ({ first: async () => undefined }) }) });
          const result = await callback({ trx });
          events.push('transaction-end');
          return result;
        },
      },
      documents: (uid: string) => {
        if (uid === 'api::enrollment-application.enrollment-application') return {
          findOne: async () => app,
          update: async () => { events.push('approved'); return { status: 'approved' }; },
        };
        if (uid === 'api::enrollment.enrollment') return {
          findMany: async () => [],
          create: async () => {
            createCount += 1;
            if (failSecondCourse && createCount === 2) throw new Error('write failed');
            events.push('enrollment-created');
          },
        };
        return { create: async () => { events.push('notification'); } };
      },
      log: { error: vi.fn() },
    };
    holder.strapi = strapi;
    const controller = (await import('../src/api/enrollment-application/controllers/enrollment-application')).default as unknown as ReviewController;
    const ctx = {
      request: { body: { data: { decision: 'approved' } } },
      params: { id: 'application-1' },
      badRequest: vi.fn(), notFound: vi.fn(),
    };
    return { controller, ctx, events };
  }

  it('creates every enrollment and marks the application approved inside one transaction', async () => {
    const { controller, ctx, events } = await setup();
    await controller.review(ctx);
    expect(events).toEqual([
      'transaction-start', 'enrollment-created', 'enrollment-created',
      'approved', 'transaction-end', 'notification',
    ]);
  });

  it('does not mark the application approved when an enrollment write fails', async () => {
    const { controller, ctx, events } = await setup(true);
    await expect(controller.review(ctx)).rejects.toThrow('write failed');
    expect(events).not.toContain('approved');
    expect(events).not.toContain('transaction-end');
  });
});
