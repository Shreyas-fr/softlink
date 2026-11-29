import { FastifyInstance } from 'fastify';
import { randomUUID } from 'crypto';
import path from 'path';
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
    const orgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    // Verify shipment belongs to caller's org
    const shipment = await server.prisma.shipment.findFirst({
      where: { id: shipmentId, orgId },
      select: { id: true },
    });
    if (!shipment) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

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
    const storageKey = `files/${randomUUID()}`;

    const retentionExpiresAt = new Date();
    retentionExpiresAt.setFullYear(retentionExpiresAt.getFullYear() + 10);

    // Store binary outside DB transaction
    await storageProvider.store(storageKey, fileBuffer, {
      'content-type': mimeType,
      'original-filename': safeFileName,
    });

    const uploadedBy = req.user?.sub ?? null;
    const documentGroupId = rawGroupId || randomUUID();
    const correlationId = randomUUID();

    const { documentVersion, job } = await server.prisma.$transaction(async (tx) => {
      const attachment = await tx.attachment.create({
        data: {
          orgId,
          entityType: 'shipment',
          entityId: shipmentId,
          fileName: safeFileName,
          mimeType,
          fileSize: fileBuffer.length,
          storageKey,
          storageBackend,
          uploadedBy: uploadedBy ?? undefined,
          description: `OneShip ${documentType}`,
          retentionExpiresAt,
        },
      });

      let nextVersion = 1;
      if (rawGroupId) {
        const latest = await tx.documentVersion.findFirst({
          where: { orgId, shipmentId, documentGroupId: rawGroupId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        if (latest) {
          nextVersion = latest.version + 1;
          await tx.documentVersion.updateMany({
            where: { orgId, shipmentId, documentGroupId: rawGroupId, isLatest: true },
            data: { isLatest: false },
          });
        }
      }

      const createdVersion = await tx.documentVersion.create({
        data: {
          orgId,
          shipmentId,
          attachmentId: attachment.id,
          documentGroupId,
          documentType,
          version: nextVersion,
          isLatest: true,
          uploadedByOrgId: orgId,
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
          orgId,
          shipmentId,
          documentVersionId: createdVersion.id,
          idempotencyKey,
          correlationId,
          schemaVersion: LOGISTICS_SCHEMA_VERSION,
          status: 'QUEUED',
        },
      });

      return { documentVersion: createdVersion, job: createdJob };
    });

    // Enqueue async extraction job via IQueueAdapter (outside DB transaction)
    try {
      const queue = container.resolve<IQueueAdapter>(TOKENS.IQueueAdapter);
      const queuePayload: DocumentProcessingQueuePayload = {
        jobId: job.id,
        orgId,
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
        { jobId: job.id, orgId, shipmentId, err: err?.message },
        'Failed to publish document processing job to queue; job remains QUEUED',
      );
    }

    server.log.info(
      {
        action: 'oneship.document.uploaded',
        actorId: uploadedBy,
        orgId,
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
        documentVersion,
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
    const orgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    const shipment = await server.prisma.shipment.findFirst({
      where: { id: shipmentId, orgId },
      select: { id: true },
    });
    if (!shipment) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    const versions = await server.prisma.documentVersion.findMany({
      where: { orgId, shipmentId },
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
    const orgId = req.orgId!;
    const { jobId } = req.params as { jobId: string };

    const job = await server.prisma.documentProcessingJob.findFirst({
      where: { id: jobId, orgId },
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

    return { data: job, error: null };
  });
}
