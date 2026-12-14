import type { Core } from '@strapi/strapi';
import { randomUUID } from 'node:crypto';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureProofDirectory, extensionForMime, proofDirectory } from '../utils/payment-proof';

/** Move proofs uploaded by the old public flow before serving any requests. */
export async function migratePaymentProofs(strapi: Core.Strapi): Promise<void> {
  const applications = await strapi.documents('api::enrollment-application.enrollment-application').findMany({
    fields: ['documentId', 'paymentProofUrl'],
    populate: { student: { fields: ['id'] } },
    limit: -1,
  });
  const oldFiles = new Set<string>();
  for (const app of applications) {
    if (!app.paymentProofUrl || app.paymentProofUrl.startsWith('proof:')) continue;
    const studentId = (app.student as { id?: number } | null)?.id;
    if (!studentId) continue;
    let pathname: string;
    try { pathname = new URL(app.paymentProofUrl).pathname; } catch { continue; }
    if (!/^\/uploads\/[^/]+$/.test(pathname)) continue;
    const oldName = path.basename(pathname);
    const file = await strapi.db.query('plugin::upload.file').findOne({ where: { url: pathname } }) as { mime?: string } | null;
    const extension = extensionForMime(file?.mime ?? '');
    if (!extension) continue;
    const newName = `${studentId}-${randomUUID()}.${extension}`;
    try {
      await ensureProofDirectory();
      await copyFile(path.join(process.cwd(), 'public/uploads', oldName), path.join(proofDirectory, newName));
      await strapi.documents('api::enrollment-application.enrollment-application').update({
        documentId: app.documentId,
        data: { paymentProofUrl: `proof:${newName}` },
      });
      oldFiles.add(pathname);
    } catch (error) {
      strapi.log.error(`Could not migrate proof for application ${app.documentId}`, error);
    }
  }

  // Remove public originals and generated image formats only after every reference moved.
  for (const url of oldFiles) {
    const stillReferenced = await strapi.documents('api::enrollment-application.enrollment-application').findMany({
      filters: { paymentProofUrl: { $contains: url } },
      fields: ['documentId'],
      limit: 1,
    });
    if (stillReferenced.length) continue;
    try {
      const file = await strapi.db.query('plugin::upload.file').findOne({ where: { url } });
      if (file) await strapi.plugin('upload').service('upload').remove(file);
    } catch (error) {
      strapi.log.error(`Could not remove public payment proof ${url}`, error);
    }
  }
}
