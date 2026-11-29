/**
 * documentProcessingWorker — async OneShip AI document extraction worker.
 *
 * Consumes QUEUES.DOCUMENT_PROCESSING jobs, retrieves uploaded document bytes
 * from IBinaryStorageProvider, calls OllamaDocQA via DocQaClient outside any DB
 * transaction, validates the logistics-v1 response with Zod, and persists
 * DocumentExtractionResult.
 */

import { Prisma, PrismaClient } from '@prisma/client';
import type { QueueMessage } from '../queue/IQueueAdapter.js';
import type { DocumentProcessingQueuePayload } from '../queue/events.js';
import type { IBinaryStorageProvider } from '../storage/IBinaryStorageProvider.js';
import { DocQaClient, DocQaError } from '../services/docIntelligence/DocQaClient.js';
import { runShipmentComparison } from '../services/docIntelligence/DiscrepancyOrchestrator.js';

export function createDocumentProcessingWorker(
  prisma: PrismaClient,
  storageProvider: IBinaryStorageProvider,
  docQaClient: DocQaClient = new DocQaClient(),
) {
  return async (message: QueueMessage): Promise<void> => {
    const payload = message.payload as DocumentProcessingQueuePayload;
    if (!payload?.jobId || !payload?.orgId) {
      throw new Error('Invalid document processing job payload: jobId and orgId are required');
    }

    const { jobId, orgId } = payload;

    const job = await prisma.documentProcessingJob.findFirst({
      where: { id: jobId, orgId },
      include: {
        documentVersion: {
          include: {
            attachment: true,
          },
        },
      },
    });

    if (!job) {
      console.warn(`[DocumentProcessingWorker] Job not found or org mismatch: jobId=${jobId}`);
      return;
    }

    if (job.status === 'COMPLETED' || job.status === 'NEEDS_REVIEW') {
      console.log(`[DocumentProcessingWorker] Job already finished (${job.status}): jobId=${jobId}`);
      return;
    }

    const nextAttempts = job.attempts + 1;
    await prisma.documentProcessingJob.updateMany({
      where: { id: job.id, orgId },
      data: {
        status: 'PROCESSING',
        attempts: nextAttempts,
        startedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      },
    });

    const attachment = job.documentVersion.attachment;
    const startedAtMs = Date.now();

    try {
      // External I/O (storage retrieval + DocQA HTTP call) MUST stay outside any DB transaction.
      const fileBytes = await storageProvider.retrieve(attachment.storageKey);

      const extraction = await docQaClient.extractDocument({
        contentBase64: fileBytes.toString('base64'),
        shipmentId: job.shipmentId,
        documentId: job.documentVersionId,
        documentVersion: job.documentVersion.version,
        documentTypeHint: job.documentVersion.documentType,
        correlationId: job.correlationId,
        idempotencyKey: job.idempotencyKey,
        schemaVersion: job.schemaVersion,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
      });

      if (extraction.status === 'FAILED') {
        await prisma.documentProcessingJob.updateMany({
          where: { id: job.id, orgId },
          data: {
            status: 'FAILED',
            errorCode: extraction.errorCode ?? 'DOCQA_EXTRACTION_FAILED',
            errorMessage: (extraction.errorMessage ?? 'Document extraction returned FAILED').slice(0, 1000),
            completedAt: new Date(),
          },
        });
        return;
      }

      const fieldsJson = extraction.fields as Prisma.InputJsonValue;
      const warningsJson = extraction.warnings as Prisma.InputJsonValue;

      await prisma.$transaction(async (tx) => {
        const existingResult = await tx.documentExtractionResult.findFirst({
          where: { jobId: job.id, orgId },
          select: { id: true },
        });

        if (existingResult) {
          await tx.documentExtractionResult.updateMany({
            where: { id: existingResult.id, orgId },
            data: {
              documentType: extraction.documentType,
              fields: fieldsJson,
              warnings: warningsJson,
              model: extraction.model ?? null,
              durationMs: extraction.durationMs ?? (Date.now() - startedAtMs),
              verificationStatus: 'UNVERIFIED',
            },
          });
        } else {
          await tx.documentExtractionResult.create({
            data: {
              orgId,
              shipmentId: job.shipmentId,
              documentVersionId: job.documentVersionId,
              jobId: job.id,
              documentType: extraction.documentType,
              schemaVersion: job.schemaVersion,
              fields: fieldsJson,
              warnings: warningsJson,
              model: extraction.model ?? null,
              durationMs: extraction.durationMs ?? (Date.now() - startedAtMs),
              isCachedFallback: false,
              verificationStatus: 'UNVERIFIED',
            },
          });
        }

        await tx.documentProcessingJob.updateMany({
          where: { id: job.id, orgId },
          data: {
            status: extraction.status,
            errorCode: null,
            errorMessage: null,
            completedAt: new Date(),
          },
        });

        await tx.shipmentEvent.create({
          data: {
            shipmentId: job.shipmentId,
            eventType: 'oneship.document_extracted',
            description: `Extracted ${extraction.documentType} (${attachment.fileName}) with status ${extraction.status}`,
            source: 'system',
            eventTime: new Date(),
            rawPayload: {
              jobId: job.id,
              documentVersionId: job.documentVersionId,
              documentType: extraction.documentType,
              status: extraction.status,
              model: extraction.model ?? null,
              warningCount: extraction.warnings.length,
            } as Prisma.InputJsonValue,
          },
        });
      });

      if (extraction.status === 'COMPLETED' || extraction.status === 'NEEDS_REVIEW') {
        try {
          const comparison = await runShipmentComparison(prisma, {
            orgId,
            shipmentId: job.shipmentId,
            triggeredBy: job.documentVersion.uploadedBy ?? null,
            triggeredByOrgId: job.documentVersion.uploadedByOrgId ?? null,
          });
          console.log(
            `[DocumentProcessingWorker] Comparison finished for shipmentId=${job.shipmentId}: ` +
            `created=${comparison.created.length} autoCorrected=${comparison.autoCorrected.length} ` +
            `existing=${comparison.existingCount} totalOpen=${comparison.totalOpen}`,
          );
        } catch (compareErr: any) {
          console.error(
            `[DocumentProcessingWorker] Discrepancy comparison failed for shipmentId=${job.shipmentId} ` +
            `(extraction jobId=${job.id} remains ${extraction.status}): ${compareErr?.message || compareErr}`,
          );
        }
      }

      console.log(
        `[DocumentProcessingWorker] Finished jobId=${job.id} status=${extraction.status} ` +
        `correlationId=${job.correlationId} in ${Date.now() - startedAtMs}ms`,
      );
    } catch (err: any) {
      const isRetryable = err instanceof DocQaError ? err.retryable : true;
      const errorCode = err instanceof DocQaError ? err.code : 'WORKER_ERROR';
      const errorMessage = (err?.message || 'Unexpected document processing error').slice(0, 1000);

      if (isRetryable && nextAttempts < job.maxAttempts) {
        await prisma.documentProcessingJob.updateMany({
          where: { id: job.id, orgId },
          data: {
            status: 'QUEUED',
            errorCode,
            errorMessage,
          },
        });
        console.warn(
          `[DocumentProcessingWorker] Retryable error on jobId=${job.id} ` +
          `(attempt ${nextAttempts}/${job.maxAttempts}, code=${errorCode}): ${errorMessage}`,
        );
        throw err;
      }

      await prisma.documentProcessingJob.updateMany({
        where: { id: job.id, orgId },
        data: {
          status: 'FAILED',
          errorCode,
          errorMessage,
          completedAt: new Date(),
        },
      });
      console.error(
        `[DocumentProcessingWorker] Terminal failure on jobId=${job.id} ` +
        `(attempt ${nextAttempts}/${job.maxAttempts}, code=${errorCode}): ${errorMessage}`,
      );
    }
  };
}
