import {
  dataFastCredentials,
  DATAFAST_LOOKUPS_PER_RUN,
  findDataFastVisitors,
  pendingDataFastVisitors,
  recordDataFastRun,
  recordDataFastVisitor,
  withProject,
  type DataFastAnswer,
} from '@dripmetric/db';
import { createDataFastHttp, DataFastRequestError, type DataFastVisitor } from './client.js';

export interface DataFastSyncOptions {
  /** Only for tests; the client refuses any host but DataFast unless `allowTestBase`. */
  baseUrl?: string;
  allowTestBase?: boolean;
  fetch?: typeof fetch;
}

export interface DataFastSyncResult {
  ran: boolean;
  /** New visitor ids found in events since the last run. */
  found: number;
  /** Visitors DataFast was asked about in this run, and how many it knew. */
  asked: number;
  known: number;
  errorKind: DataFastRequestError['kind'] | null;
}

/**
 * One project's DataFast run (M25), in three steps so no transaction is held open
 * across the network: find new visitor ids and read the key; ask DataFast about the
 * oldest few; store the answers. A refusal from DataFast stops the run where it is and
 * is recorded in our own words; the next run carries on from the same visitor.
 */
export async function syncDataFast(
  projectId: number,
  now: Date,
  options: DataFastSyncOptions = {},
): Promise<DataFastSyncResult> {
  const setup = await withProject(
    projectId,
    async (db) => {
      const credentials = await dataFastCredentials(db);
      if (!credentials) return null;
      const found = await findDataFastVisitors(db, now);
      const pending = await pendingDataFastVisitors(db, DATAFAST_LOOKUPS_PER_RUN);
      return { key: credentials.websiteKey, found, pending };
    },
    { worker: true },
  );
  if (!setup) return { ran: false, found: 0, asked: 0, known: 0, errorKind: null };

  const http = createDataFastHttp({
    apiKey: setup.key,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.allowTestBase ? { allowTestBase: true } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const answers: { visitorId: string; answer: DataFastAnswer | null }[] = [];
  let failure: DataFastRequestError | null = null;
  for (const visitorId of setup.pending) {
    try {
      const visitor: DataFastVisitor | null = await http.visitor(visitorId);
      answers.push({ visitorId, answer: visitor });
    } catch (error) {
      if (!(error instanceof DataFastRequestError)) throw error;
      failure = error;
      break;
    }
  }

  await withProject(
    projectId,
    async (db) => {
      for (const { visitorId, answer } of answers) {
        await recordDataFastVisitor(db, visitorId, answer, now);
      }
      await recordDataFastRun(
        db,
        now,
        failure ? { kind: failure.kind, message: failure.message } : null,
      );
    },
    { worker: true },
  );

  return {
    ran: true,
    found: setup.found,
    asked: answers.length,
    known: answers.filter((a) => a.answer !== null).length,
    errorKind: failure?.kind ?? null,
  };
}
