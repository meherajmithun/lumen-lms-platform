import { factories } from '@strapi/strapi';
import type { ApiContext } from '../../../utils/context';
import { bodyData } from '../../../utils/request';
import { comboDiscountFor, DEFAULT_COMBO_TIERS, normalizeComboTiers } from '../../../utils/combo-discount';
import { ROLES } from '../../../constants/roles';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureProofDirectory, existingProof, extensionForMime, proofDirectory, proofMime, proofName } from '../../../utils/payment-proof';
const finalPrice = (p: number, d: number) => Math.round(p * (1 - Math.min(100, Math.max(0, d)) / 100) * 100) / 100;
export default factories.createCoreController('api::enrollment-application.enrollment-application', ({ strapi }) => ({
  async uploadProof(ctx: ApiContext) {
    const files = (ctx.request as typeof ctx.request & { files?: Record<string, unknown> }).files;
    const file = files?.files as { filepath?: string; mimetype?: string; size?: number } | undefined;
    const extension = extensionForMime(file?.mimetype ?? '');
    if (!file?.filepath || !extension || !file.size || file.size > 5 * 1024 * 1024) {
      return ctx.badRequest('Payment proof must be an image of 5 MB or smaller');
    }
    const name = `${ctx.state.user!.id}-${randomUUID()}.${extension}`;
    await ensureProofDirectory();
    await copyFile(file.filepath, path.join(proofDirectory, name));
    return { data: { proof: `proof:${name}` } };
  },
  async submit(ctx: ApiContext) {
    const input = bodyData(ctx); const user = ctx.state.user!;
    const ids = Array.isArray(input.courseIds) ? [...new Set(input.courseIds.filter((v): v is string => typeof v === 'string'))] : [];
    if (!ids.length) return ctx.badRequest('Select at least one course');
    for (const key of ['name','email','phone','discord','institution','paymentMethod','paymentProofUrl']) if (typeof input[key] !== 'string' || !(input[key] as string).trim()) return ctx.badRequest(`${key} is required`);
    const phone = String(input.phone).trim();
    if (!/^\d{11}$/.test(phone)) return ctx.badRequest('Mobile number must contain exactly 11 digits');
    const name = proofName(input.paymentProofUrl, user.id);
    if (!name || !await existingProof(name)) return ctx.badRequest('Upload your own payment proof image');
    if (!['bkash','rocket','nagad'].includes(input.paymentMethod as string)) return ctx.badRequest('Invalid payment method');
    const courses = await strapi.documents('api::course.course').findMany({ filters: { documentId: { $in: ids }, isPublished: true }, fields: ['documentId','title','price','discountPercent'], limit: -1 });
    if (courses.length !== ids.length) return ctx.badRequest('A selected course is unavailable');
    const summary = courses.map(c => ({ documentId: c.documentId, title: String(c.title ?? 'Course'), amount: finalPrice(Number(c.price), Number(c.discountPercent ?? 0)) }));
    const subtotal = summary.reduce((sum, c) => sum + c.amount, 0);
    const [[offer], priorEnrollments] = await Promise.all([
      strapi.documents('api::combo-offer.combo-offer').findMany({ fields: ['tiers','loyaltyDiscount','isActive'], limit: 1, sort: 'updatedAt:desc' }),
      strapi.documents('api::enrollment.enrollment').findMany({
        filters: { student: { id: user.id } },
        fields: ['documentId'],
        populate: { course: { fields: ['documentId'] } },
        limit: -1,
      }),
    ]);
    const enrolledCourseIds = new Set(priorEnrollments.map((enrollment) =>
      (enrollment.course as { documentId?: string } | null)?.documentId
    ));
    if (ids.some((id) => enrolledCourseIds.has(id))) {
      return ctx.conflict('You are already enrolled in one or more selected courses');
    }
    const tiers = offer ? normalizeComboTiers(offer.tiers) : DEFAULT_COMBO_TIERS;
    const comboDiscount = offer?.isActive === false ? 0 : Math.min(subtotal, comboDiscountFor(ids.length, tiers));
    const configuredLoyaltyDiscount = offer ? Number(offer.loyaltyDiscount ?? 300) : 300;
    const loyaltyDiscount = offer?.isActive === false || priorEnrollments.length === 0 ? 0 : Math.min(subtotal - comboDiscount, configuredLoyaltyDiscount);
    const totalAmount = Math.max(0, subtotal - comboDiscount - loyaltyDiscount);
    const created = await strapi.documents('api::enrollment-application.enrollment-application').create({ data: { student: user.id, courseIds: ids, courseSummary: summary, name: (input.name as string).trim(), email: (input.email as string).trim(), phone, discord: String(input.discord ?? '').trim(), institution: String(input.institution ?? '').trim(), paymentMethod: input.paymentMethod as 'bkash'|'rocket'|'nagad', paymentProofUrl: (input.paymentProofUrl as string).trim(), comboDiscount, loyaltyDiscount, totalAmount, status: 'pending' } });
    try {
      const contentManagers = await strapi.query('plugin::users-permissions.user').findMany({
        where: { role: { type: ROLES.CONTENT_MANAGER }, blocked: false },
        select: ['id'],
      }) as Array<{ id: number }>;
      const courseNames = summary.map((course) => course.title).join(', ');
      const notifications = await Promise.allSettled(
        contentManagers.map((manager) =>
          strapi.documents('api::notification.notification').create({
            data: {
              recipient: manager.id,
              type: 'enrollment_request',
              title: 'New enrollment request',
              message: `${String(input.name).trim()}: ${courseNames}`.slice(0, 240),
              href: '/enrollment-requests',
              sourceKey: `enrollment:${created.documentId}`,
            },
          })
        )
      );
      const failures = notifications.filter((result) => result.status === 'rejected').length;
      if (failures > 0) strapi.log.error(`Could not create ${failures} enrollment request notifications`);
    } catch (error) {
      strapi.log.error('Could not notify Content Managers about an enrollment request', error);
    }
    return { data: { documentId: created.documentId, status: created.status, comboDiscount, loyaltyDiscount, totalAmount } };
  },
  async queue() { return { data: await strapi.documents('api::enrollment-application.enrollment-application').findMany({ populate: { student: { fields: ['id','username','email'] } }, sort: 'createdAt:desc', limit: -1 }) }; },
  async proof(ctx: ApiContext) {
    const app = await strapi.documents('api::enrollment-application.enrollment-application').findOne({
      documentId: ctx.params.id,
      populate: { student: { fields: ['id'] } },
    });
    if (!app) return ctx.notFound('Application not found');
    const studentId = (app.student as { id?: number } | null)?.id;
    const name = studentId ? proofName(app.paymentProofUrl, studentId) : null;
    const file = name ? await existingProof(name) : null;
    if (!file || !name) return ctx.notFound('Payment proof not found');
    ctx.set('Cache-Control', 'private, no-store');
    ctx.type = proofMime(name) ?? 'application/octet-stream';
    ctx.body = createReadStream(file);
  },
  async mine(ctx: ApiContext) {
    const rows = await strapi.documents('api::enrollment-application.enrollment-application').findMany({
      filters: { student: { id: ctx.state.user!.id } },
      fields: ['documentId', 'courseSummary', 'status', 'createdAt', 'reviewedAt'],
      sort: 'createdAt:desc',
      limit: 50,
    });
    return { data: rows };
  },
  async review(ctx: ApiContext) {
    const decision = bodyData(ctx).decision;
    if (!['approved','rejected'].includes(decision as string)) return ctx.badRequest('Invalid decision');
    const result = await strapi.db.transaction(async ({ trx }) => {
      // Serialize reviews of the same application, including concurrent reviewers.
      await trx('enrollment_applications').where({ document_id: ctx.params.id }).forUpdate().first();
      const app = await strapi.documents('api::enrollment-application.enrollment-application').findOne({ documentId: ctx.params.id, populate: { student: { fields: ['id'] } } });
      if (!app) return { error: 'not-found' as const };
      if (app.status !== 'pending') return { error: 'reviewed' as const };
      const studentId = (app.student as {id:number}).id;
      // Reviews for separate applications by one student must also serialize.
      await trx('up_users').where({ id: studentId }).forUpdate().first();
      if (decision === 'approved') {
        for (const courseId of app.courseIds as string[]) {
          const [row] = await strapi.documents('api::enrollment.enrollment').findMany({ filters: { student: { id: studentId }, course: { documentId: courseId } }, limit: 1 });
          if (!row) await strapi.documents('api::enrollment.enrollment').create({ data: { student: studentId, course: courseId, enrolledAt: new Date(), status: 'active' } });
        }
      }
      const updated = await strapi.documents('api::enrollment-application.enrollment-application').update({ documentId: ctx.params.id, data: { status: decision as 'approved'|'rejected', reviewedAt: new Date() } });
      return { app, studentId, updated };
    });
    if ('error' in result) return result.error === 'not-found' ? ctx.notFound('Application not found') : ctx.badRequest('Already reviewed');
    const { app, studentId, updated } = result;
    const courseNames = (app.courseSummary as Array<{ title?: string }>).map((course) => course.title).filter(Boolean).join(', ');
    try {
      await strapi.documents('api::notification.notification').create({
        data: {
          recipient: studentId,
          type: decision === 'approved' ? 'payment_approved' : 'payment_rejected',
          title: decision === 'approved' ? 'Payment accepted' : 'Payment rejected',
          message: courseNames || 'Your enrollment application was reviewed.',
          href: decision === 'approved' ? '/my-courses' : '/enroll',
        },
      });
    } catch (error) {
      strapi.log.error('Could not create enrollment notification', error);
    }
    return { data: updated };
  }
}));
