import { FastifyInstance } from 'fastify';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import path from 'path';
import type { Prisma } from '@prisma/client';
import { container } from '../di/container.js';
import { TOKENS } from '../di/tokens.js';
import type { IBinaryStorageProvider } from '../storage/IBinaryStorageProvider.js';
import type { IQueueAdapter } from '../queue/IQueueAdapter.js';
import { QUEUES, type DocumentProcessingQueuePayload } from '../queue/events.js';
import {
  computeDocumentIdempotencyKey,
  LOGISTICS_SCHEMA_VERSION,
  ONESHIP_DOCUMENT_TYPES,
  type OneShipDocumentType,
} from '../services/docIntelligence/logisticsSchema.js';
import {
  assertShipmentAccess,
  ShipmentAccessError,
  type ShipmentAccessResult,
} from '../services/docIntelligence/shipmentAccess.js';

const MAX_ONESHIP_FILE_SIZE = 15 * 1024 * 1024; // 15 MB

const ALLOWED_MIME_TYPES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/plain',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const DOCUMENT_SHA256_REGEX = /\bsha256:([a-f0-9]{64})\b/i;

export function computeSha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function extractDocumentSha256(description?: string | null): string | null {
  if (!description) return null;
  const match = description.match(DOCUMENT_SHA256_REGEX);
  return match ? match[1].toLowerCase() : null;
}

export function sanitizeFileName(rawName: string | undefined): string {
  const base = path.basename((rawName || '').trim());
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 200);
  return cleaned || 'document';
}

export function validateMagicBytes(mimeType: string, buf: Buffer): boolean {
  if (!buf || buf.length === 0) return false;

  switch (mimeType) {
    case 'application/pdf':
      // %PDF
      return buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
    case 'image/png':
      // 89 50 4E 47 0D 0A 1A 0A
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case 'image/jpeg':
      // FF D8 FF
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'application/zip':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      // PK\x03\x04
      return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    case 'text/plain': {
      const sampleLen = Math.min(buf.length, 512);
      for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0x00) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

export async function oneshipDocumentRoutes(server: FastifyInstance) {
  const storageProvider = container.resolve<IBinaryStorageProvider>(TOKENS.IBinaryStorageProvider);
  const storageBackend = process.env.S3_ENDPOINT && process.env.S3_BUCKET ? 's3' : 'database';

  // POST /api/v1/oneship/shipments/:shipmentId/documents
  server.post('/api/v1/oneship/shipments/:shipmentId/documents', {
    schema: {
      description:
        'Upload a logistics document for a shipment, create a versioned DocumentVersion, and enqueue async AI extraction.',
      tags: ['OneShip Documents'],
      consumes: ['multipart/form-data'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'upload_document',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }
    const ownerOrgId = access.ownerOrgId;

    const filePart = await req.file();
    if (!filePart) {
      reply.code(400);
      return { data: null, error: 'No file uploaded. Send multipart form with field "file".' };
    }

    const rawDocType = ((filePart.fields.documentType as any)?.value as string | undefined)?.trim();
    const rawGroupId = ((filePart.fields.documentGroupId as any)?.value as string | undefined)?.trim();

    if (!rawDocType || !(ONESHIP_DOCUMENT_TYPES as readonly string[]).includes(rawDocType)) {
      reply.code(400);
      return {
        data: null,
        error: `documentType is required and must be one of: ${ONESHIP_DOCUMENT_TYPES.join(', ')}`,
      };
    }
    const documentType = rawDocType as OneShipDocumentType;

    const mimeType = (filePart.mimetype || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      reply.code(400);
      return {
        data: null,
        error: `Unsupported file type "${mimeType}". Allowed: PDF, PNG, JPEG, TXT, ZIP, DOCX, XLSX.`,
      };
    }

    const fileBuffer = await filePart.toBuffer();
    if (fileBuffer.length === 0) {
      reply.code(400);
      return { data: null, error: 'Uploaded file is empty' };
    }
    if (fileBuffer.length > MAX_ONESHIP_FILE_SIZE) {
      reply.code(400);
      return {
        data: null,
        error: `File too large. Maximum allowed size is ${MAX_ONESHIP_FILE_SIZE / (1024 * 1024)} MB.`,
      };
    }

    if (!validateMagicBytes(mimeType, fileBuffer)) {
      reply.code(400);
      return {
        data: null,
        error: 'File content does not match the declared MIME type.',
      };
    }

    const safeFileName = sanitizeFileName(filePart.filename);
    const sha256 = computeSha256Hex(fileBuffer);
    const storageKey = `files/${randomUUID()}`;

    const retentionExpiresAt = new Date();
    retentionExpiresAt.setFullYear(retentionExpiresAt.getFullYear() + 10);

    // Store binary outside DB transaction
    await storageProvider.store(storageKey, fileBuffer, {
      'content-type': mimeType,
      'original-filename': safeFileName,
      'sha256': sha256,
    });

    const uploadedBy = req.user?.sub ?? null;
    const correlationId = randomUUID();

    const { documentVersion, job } = await server.prisma.$transaction(async (tx) => {
      const attachment = await tx.attachment.create({
        data: {
          orgId: ownerOrgId,
          entityType: 'shipment',
          entityId: shipmentId,
          fileName: safeFileName,
          mimeType,
          fileSize: fileBuffer.length,
          storageKey,
          storageBackend,
          uploadedBy: uploadedBy ?? undefined,
          description: `OneShip ${documentType} | sha256:${sha256}`,
          retentionExpiresAt,
        },
      });

      let documentGroupId = rawGroupId || '';
      if (!documentGroupId) {
        const existingSlot = await tx.documentVersion.findFirst({
          where: { orgId: ownerOrgId, shipmentId, documentType, isLatest: true },
          orderBy: { version: 'desc' },
          select: { documentGroupId: true },
        });
        documentGroupId = existingSlot?.documentGroupId || randomUUID();
      }

      let nextVersion = 1;
      const latestInGroup = await tx.documentVersion.findFirst({
        where: { orgId: ownerOrgId, shipmentId, documentGroupId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      if (latestInGroup) {
        nextVersion = latestInGroup.version + 1;
        await tx.documentVersion.updateMany({
          where: { orgId: ownerOrgId, shipmentId, documentGroupId, isLatest: true },
          data: { isLatest: false },
        });
      }

      const createdVersion = await tx.documentVersion.create({
        data: {
          orgId: ownerOrgId,
          shipmentId,
          attachmentId: attachment.id,
          documentGroupId,
          documentType,
          version: nextVersion,
          isLatest: true,
          uploadedByOrgId: callerOrgId,
          uploadedBy,
          approvalStatus: 'UNVERIFIED',
        },
        include: {
          attachment: true,
        },
      });

      const idempotencyKey = computeDocumentIdempotencyKey(
        shipmentId,
        createdVersion.id,
        createdVersion.version,
        LOGISTICS_SCHEMA_VERSION,
      );

      const createdJob = await tx.documentProcessingJob.create({
        data: {
          orgId: ownerOrgId,
          shipmentId,
          documentVersionId: createdVersion.id,
          idempotencyKey,
          correlationId,
          schemaVersion: LOGISTICS_SCHEMA_VERSION,
          status: 'QUEUED',
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: ownerOrgId,
          entityType: 'document_version',
          entityId: createdVersion.id,
          action: 'oneship.document_uploaded',
          description: `Uploaded ${documentType} v${createdVersion.version} (${safeFileName})`,
          userId: uploadedBy,
          changes: {
            shipmentId,
            documentGroupId,
            documentType,
            version: createdVersion.version,
            fileName: safeFileName,
            uploadedByOrgId: callerOrgId,
            jobId: createdJob.id,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.document_uploaded',
          description: `Uploaded ${documentType} v${createdVersion.version} (${safeFileName})`,
          source: 'user',
          eventTime: new Date(),
          rawPayload: {
            documentVersionId: createdVersion.id,
            documentGroupId,
            documentType,
            version: createdVersion.version,
            fileName: safeFileName,
            uploadedByOrgId: callerOrgId,
            uploadedBy,
            jobId: createdJob.id,
          } as Prisma.InputJsonValue,
        },
      });

      return { documentVersion: createdVersion, job: createdJob };
    });

    // Enqueue async extraction job via IQueueAdapter (outside DB transaction)
    try {
      const queue = container.resolve<IQueueAdapter>(TOKENS.IQueueAdapter);
      const queuePayload: DocumentProcessingQueuePayload = {
        jobId: job.id,
        orgId: ownerOrgId,
        shipmentId,
        documentVersionId: documentVersion.id,
        correlationId: job.correlationId,
      };
      await queue.publish(QUEUES.DOCUMENT_PROCESSING, {
        type: QUEUES.DOCUMENT_PROCESSING,
        payload: queuePayload,
        metadata: {
          sourceId: documentVersion.id,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      server.log.warn(
        { jobId: job.id, orgId: ownerOrgId, shipmentId, err: err?.message },
        'Failed to publish document processing job to queue; job remains QUEUED',
      );
    }

    server.log.info(
      {
        action: 'oneship.document.uploaded',
        actorId: uploadedBy,
        callerOrgId,
        ownerOrgId,
        shipmentId,
        documentVersionId: documentVersion.id,
        jobId: job.id,
        documentType,
        version: documentVersion.version,
      },
      'OneShip document uploaded and queued for AI extraction',
    );

    reply.code(201);
    return {
      data: {
        documentVersion: {
          ...documentVersion,
          sha256,
        },
        job,
      },
      error: null,
    };
  });

  // GET /api/v1/oneship/shipments/:shipmentId/documents
  server.get('/api/v1/oneship/shipments/:shipmentId/documents', {
    schema: {
      description: 'List OneShip document versions for a shipment with attachment, latest processing job, and extraction result.',
      tags: ['OneShip Documents'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const versions = await server.prisma.documentVersion.findMany({
      where: { orgId: access.ownerOrgId, shipmentId },
      include: {
        attachment: true,
        processingJobs: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            extractionResult: true,
          },
        },
        extractionResults: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    const data = versions.map(({ processingJobs, extractionResults, ...version }) => {
      const latestJob = processingJobs[0] ?? null;
      const extractionResult = latestJob?.extractionResult ?? extractionResults[0] ?? null;
      return {
        ...version,
        sha256: extractDocumentSha256(version.attachment?.description),
        job: latestJob,
        extractionResult,
      };
    });

    return { data, error: null };
  });

  // GET /api/v1/oneship/jobs/:jobId
  server.get('/api/v1/oneship/jobs/:jobId', {
    schema: {
      description: 'Get OneShip document processing job status and extraction result.',
      tags: ['OneShip Documents'],
      params: {
        type: 'object',
        required: ['jobId'],
        properties: {
          jobId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { jobId } = req.params as { jobId: string };

    const job = await server.prisma.documentProcessingJob.findFirst({
      where: {
        id: jobId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
      include: {
        extractionResult: true,
        documentVersion: {
          include: {
            attachment: true,
          },
        },
      },
    });

    if (!job) {
      reply.code(404);
      return { data: null, error: 'Document processing job not found' };
    }

    try {
      await assertShipmentAccess(server.prisma, {
        shipmentId: job.shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    return { data: job, error: null };
  });

  // POST /api/v1/oneship/documents/:docVersionId/verify
  server.post('/api/v1/oneship/documents/:docVersionId/verify', {
    schema: {
      description: 'Approve or reject a OneShip document version and mark its extraction result as verified.',
      tags: ['OneShip Documents'],
      params: {
        type: 'object',
        required: ['docVersionId'],
        properties: {
          docVersionId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['status'],
        properties: {
          status: { type: 'string', enum: ['APPROVED', 'REJECTED'] },
          notes: { type: 'string', maxLength: 2000 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { docVersionId } = req.params as { docVersionId: string };
    const { status, notes } = req.body as { status: 'APPROVED' | 'REJECTED'; notes?: string };

    const docVersion = await server.prisma.documentVersion.findFirst({
      where: {
        id: docVersionId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
    });

    if (!docVersion) {
      reply.code(404);
      return { data: null, error: 'Document version not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: docVersion.shipmentId,
        callerOrgId,
        action: 'verify_document',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const now = new Date();
    const updatedVersion = await server.prisma.$transaction(async (tx) => {
      const updated = await tx.documentVersion.update({
        where: { id: docVersion.id, orgId: access.ownerOrgId },
        data: {
          approvalStatus: status,
          approvedBy: actorId,
          approvedAt: now,
        },
        include: {
          attachment: true,
        },
      });

      await tx.documentExtractionResult.updateMany({
        where: { orgId: access.ownerOrgId, documentVersionId: docVersion.id },
        data: {
          verificationStatus: 'VERIFIED',
          verifiedBy: actorId,
          verifiedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'document_version',
          entityId: docVersion.id,
          action: 'oneship.document_verified',
          description: `Document ${docVersion.documentType} v${docVersion.version} marked ${status}${notes ? `: ${notes}` : ''}`,
          userId: actorId,
          changes: {
            shipmentId: docVersion.shipmentId,
            previousStatus: docVersion.approvalStatus,
            approvalStatus: status,
            verificationStatus: 'VERIFIED',
            notes: notes ?? null,
            verifiedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId: docVersion.shipmentId,
          eventType: 'oneship.document_verified',
          description: `Document ${docVersion.documentType} v${docVersion.version} ${status.toLowerCase()}${notes ? ` (${notes})` : ''}`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            documentVersionId: docVersion.id,
            documentType: docVersion.documentType,
            version: docVersion.version,
            status,
            notes: notes ?? null,
            verifiedBy: actorId,
            verifiedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      return updated;
    });

    return { data: updatedVersion, error: null };
  });

  // GET /api/v1/oneship/documents/:docVersionId/download
  server.get('/api/v1/oneship/documents/:docVersionId/download', {
    schema: {
      description: 'Securely download the binary attachment for a OneShip document version.',
      tags: ['OneShip Documents'],
      params: {
        type: 'object',
        required: ['docVersionId'],
        properties: {
          docVersionId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { docVersionId } = req.params as { docVersionId: string };

    const docVersion = await server.prisma.documentVersion.findFirst({
      where: {
        id: docVersionId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
      include: {
        attachment: true,
      },
    });

    if (!docVersion || !docVersion.attachment) {
      reply.code(404);
      return { data: null, error: 'Document version not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: docVersion.shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    let fileBuffer: Buffer;
    try {
      fileBuffer = await storageProvider.retrieve(docVersion.attachment.storageKey);
    } catch (err: any) {
      server.log.error(
        { docVersionId, storageKey: docVersion.attachment.storageKey, err: err?.message },
        'Failed to retrieve document attachment from binary storage',
      );
      reply.code(404);
      return { data: null, error: 'Document file not found in storage' };
    }

    const safeFileName = sanitizeFileName(docVersion.attachment.fileName);
    const contentType = docVersion.attachment.mimeType || 'application/octet-stream';

    // SHA-256 digital document integrity verification
    const actualSha256 = computeSha256Hex(fileBuffer);
    const expectedSha256 = extractDocumentSha256(docVersion.attachment.description);
    if (expectedSha256) {
      const actualBuf = Buffer.from(actualSha256, 'utf8');
      const expectedBuf = Buffer.from(expectedSha256, 'utf8');
      const matches = actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
      if (!matches) {
        await server.prisma.auditLog.create({
          data: {
            orgId: access.ownerOrgId,
            entityType: 'document_version',
            entityId: docVersionId,
            action: 'document.integrity_failed',
            description: `Document integrity verification failed for ${docVersion.documentType} v${docVersion.version} (${safeFileName})`,
            userId: actorId,
            changes: {
              shipmentId: docVersion.shipmentId,
              documentType: docVersion.documentType,
              version: docVersion.version,
              fileName: safeFileName,
              expectedSha256,
              actualSha256,
              downloadedByOrgId: callerOrgId,
            } as Prisma.InputJsonValue,
          },
        });
        reply.code(500);
        return {
          data: null,
          error: 'Document integrity verification failed (SHA-256 mismatch)',
        };
      }
    }

    await server.prisma.auditLog.create({
      data: {
        orgId: access.ownerOrgId,
        entityType: 'document_version',
        entityId: docVersionId,
        action: 'document.downloaded',
        description: `Downloaded ${docVersion.documentType} v${docVersion.version} (${safeFileName})`,
        userId: actorId,
        changes: {
          shipmentId: docVersion.shipmentId,
          documentType: docVersion.documentType,
          version: docVersion.version,
          fileName: safeFileName,
          sha256: actualSha256,
          downloadedByOrgId: callerOrgId,
        } as Prisma.InputJsonValue,
      },
    });

    reply
      .header('Content-Disposition', `attachment; filename="${safeFileName}"`)
      .header('Content-Type', contentType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Document-SHA256', actualSha256)
      .header('Cache-Control', 'private, no-store');

    return reply.send(fileBuffer);
  });
}
