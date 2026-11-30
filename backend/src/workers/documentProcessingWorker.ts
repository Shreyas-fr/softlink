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
import { DocQaClient, DocQaError, type DocQaHealthResult } from '../services/docIntelligence/DocQaClient.js';
import type { DocQaExtractResponse } from '../services/docIntelligence/logisticsSchema.js';
import { getCachedExtractionFixture } from '../services/docIntelligence/cachedExtractionFixtures.js';
import { runShipmentComparison } from '../services/docIntelligence/DiscrepancyOrchestrator.js';
import { ONESHIP_TWIN_EVENT_TYPES } from '../services/docIntelligence/digitalTwin/eventContracts.js';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
} from '../services/docIntelligence/digitalTwin/OneShipEventEmitter.js';

function isDocQaOrOllamaUnavailable(health: DocQaHealthResult): boolean {
  if (!health.ok) {
    return true;
  }
  if (health.body && typeof health.body === 'object') {
    const body = health.body as Record<string, unknown>;
    if (body.ok === false || body.ollamaReachable === false) {
      return true;
    }
    if (
      typeof body.status === 'string' &&
      ['degraded', 'unhealthy', 'down', 'error'].includes(body.status.toLowerCase())
    ) {
      return true;
    }
    if (body.ollama && typeof body.ollama === 'object') {
      const ollama = body.ollama as Record<string, unknown>;
      if (ollama.ok === false || ollama.reachable === false || ollama.available === false) {
        return true;
      }
    }
  }
  return false;
}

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

    // Security recheck: if uploaded by a partner org, verify partner access is still ACCEPTED before processing
    if (
      job.documentVersion.uploadedByOrgId &&
      job.documentVersion.uploadedByOrgId !== job.orgId
    ) {
      const activePartner = await prisma.shipmentPartner.findFirst({
        where: {
          orgId: job.orgId,
          shipmentId: job.shipmentId,
          partnerOrgId: job.documentVersion.uploadedByOrgId,
          status: 'ACCEPTED',
        },
        select: { id: true },
      });

      if (!activePartner) {
        const errorMessage = 'Uploading organization access was revoked before processing';
        await prisma.documentProcessingJob.updateMany({
          where: { id: job.id, orgId },
          data: {
            status: 'FAILED',
            errorCode: 'ACCESS_REVOKED',
            errorMessage,
            completedAt: new Date(),
          },
        });

        if (prisma.auditLog) {
          await prisma.auditLog.create({
            data: {
              orgId,
              entityType: 'document_processing_job',
              entityId: job.id,
              action: 'document.processing_aborted_access_revoked',
              description: `Aborted extraction for ${job.documentVersion.documentType} v${job.documentVersion.version}: uploading org ${job.documentVersion.uploadedByOrgId} access revoked`,
              userId: job.documentVersion.uploadedBy ?? null,
              changes: {
                shipmentId: job.shipmentId,
                documentVersionId: job.documentVersionId,
                uploadedByOrgId: job.documentVersion.uploadedByOrgId,
                errorCode: 'ACCESS_REVOKED',
              } as Prisma.InputJsonValue,
            },
          });
        }

        console.warn(
          `[DocumentProcessingWorker] Aborted jobId=${job.id}: uploading org ${job.documentVersion.uploadedByOrgId} no longer has ACCEPTED access to shipment ${job.shipmentId}`,
        );
        return;
      }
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

    const persistExtractionAndCompare = async (
      extraction: DocQaExtractResponse,
      isCachedFallback: boolean,
    ): Promise<void> => {
      const fieldsJson = extraction.fields as Prisma.InputJsonValue;
      const warningsJson = extraction.warnings as Prisma.InputJsonValue;
      const descriptionSuffix = isCachedFallback ? ' [cached fallback]' : '';

      const { extractEvt, extractEvtPersisted } = await prisma.$transaction(async (tx) => {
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
              isCachedFallback,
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
              isCachedFallback,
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
            description: `Extracted ${extraction.documentType} (${attachment.fileName}) with status ${extraction.status}${descriptionSuffix}`,
            source: 'system',
            eventTime: new Date(),
            rawPayload: {
              jobId: job.id,
              documentVersionId: job.documentVersionId,
              documentType: extraction.documentType,
              status: extraction.status,
              model: extraction.model ?? null,
              warningCount: extraction.warnings.length,
              isCachedFallback,
            } as Prisma.InputJsonValue,
          },
        });

        const extractEvt = buildOneShipDomainEvent({
          eventName: ONESHIP_TWIN_EVENT_TYPES.EXTRACTION_COMPLETED,
          orgId,
          shipmentId: job.shipmentId,
          sourceRevision: `job:${job.id}:${extraction.status}`,
          actorId: job.documentVersion.uploadedBy ?? null,
          correlationId: job.correlationId,
          source: 'worker',
          payload: {
            jobId: job.id,
            documentVersionId: job.documentVersionId,
            status: extraction.status,
            isCachedFallback,
          },
        });
        const extractEvtPersisted = await persistOneShipOutboxEvent(tx, extractEvt);
        return { extractEvt, extractEvtPersisted };
      });

      await fanOutOneShipOutboxEvent(extractEvt, extractEvtPersisted);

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
    };

    // Path A (opt-in only): ONESHIP_CACHED_EXTRACTION=1 uses pre-recorded sample fixture when matched.
    if (process.env.ONESHIP_CACHED_EXTRACTION === '1') {
      const cachedFixture = getCachedExtractionFixture(
        attachment.fileName,
        job.documentVersion.documentType,
        job.correlationId,
      );
      if (cachedFixture) {
        await persistExtractionAndCompare(cachedFixture, true);
        console.warn(
          `[DocumentProcessingWorker] Used opt-in cached fallback fixture (ONESHIP_CACHED_EXTRACTION=1) ` +
          `for jobId=${job.id} file=${attachment.fileName} correlationId=${job.correlationId}`,
        );
        return;
      }
    }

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
        const failCode = extraction.errorCode ?? 'DOCQA_EXTRACTION_FAILED';
        const failMsg = (extraction.errorMessage ?? 'Document extraction returned FAILED').slice(0, 1000);
        const failEvt = buildOneShipDomainEvent({
          eventName: ONESHIP_TWIN_EVENT_TYPES.EXTRACTION_FAILED,
          orgId,
          shipmentId: job.shipmentId,
          sourceRevision: `job:${job.id}:FAILED`,
          actorId: job.documentVersion.uploadedBy ?? null,
          correlationId: job.correlationId,
          source: 'worker',
          payload: { jobId: job.id, documentVersionId: job.documentVersionId, errorCode: failCode },
        });
        const failPersisted = await prisma.$transaction(async (tx) => {
          await tx.documentProcessingJob.updateMany({
            where: { id: job.id, orgId },
            data: {
              status: 'FAILED',
              errorCode: failCode,
              errorMessage: failMsg,
              completedAt: new Date(),
            },
          });
          return persistOneShipOutboxEvent(tx, failEvt);
        });
        await fanOutOneShipOutboxEvent(failEvt, failPersisted, prisma);
        return;
      }

      await persistExtractionAndCompare(extraction, false);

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

      // Path B (Ollama/DocQA outage fallback on final attempt only):
      // Only when live DocQA failed with a retryable DocQaError, confirm health is down,
      // and use a cached fixture ONLY if the uploaded file matches one of the 3 sample PDFs.
      if (err instanceof DocQaError && err.retryable && nextAttempts >= job.maxAttempts) {
        const health = await docQaClient.checkHealth();
        if (isDocQaOrOllamaUnavailable(health)) {
          const cachedFixture = getCachedExtractionFixture(
            attachment.fileName,
            job.documentVersion.documentType,
            job.correlationId,
          );
          if (cachedFixture) {
            await persistExtractionAndCompare(cachedFixture, true);
            console.warn(
              `[DocumentProcessingWorker] Cached fallback fixture used after live DocQA/Ollama outage ` +
              `on final attempt (${nextAttempts}/${job.maxAttempts}, code=${errorCode}, healthStatus=${health.status}) ` +
              `for jobId=${job.id} file=${attachment.fileName} correlationId=${job.correlationId}`,
            );
            return;
          }
        }
      }

      const failEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.EXTRACTION_FAILED,
        orgId,
        shipmentId: job.shipmentId,
        sourceRevision: `job:${job.id}:FAILED`,
        actorId: job.documentVersion.uploadedBy ?? null,
        correlationId: job.correlationId,
        source: 'worker',
        payload: { jobId: job.id, documentVersionId: job.documentVersionId, errorCode },
      });
      const failPersisted = await prisma.$transaction(async (tx) => {
        await tx.documentProcessingJob.updateMany({
          where: { id: job.id, orgId },
          data: {
            status: 'FAILED',
            errorCode,
            errorMessage,
            completedAt: new Date(),
          },
        });
        return persistOneShipOutboxEvent(tx, failEvt);
      });
      await fanOutOneShipOutboxEvent(failEvt, failPersisted, prisma);
      console.error(
        `[DocumentProcessingWorker] Terminal failure on jobId=${job.id} ` +
        `(attempt ${nextAttempts}/${job.maxAttempts}, code=${errorCode}): ${errorMessage}`,
      );
    }
  };
}
