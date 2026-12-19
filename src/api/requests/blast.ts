import {http, results, toApiError} from '@/lib/http';
import type {
  BlastCampaign,
  BlastCampaignAction,
  BlastCampaignDetail,
  BlastCampaignPayload,
  BlastDevice,
  BlastOptOut,
  BlastOptOutRemoval,
  BlastPage,
  BlastPreview,
  BlastPreviewPayload,
  BlastStatus,
} from '@/api/contracts/blast';

// Restricted Blast is SYSTEM-ADMIN ONLY (Instinct round 2): every
// call goes to /api/admin/blast/* (http baseURL is /api) with an
// explicit tenant_id query parameter naming the tenant the
// super-admin selected — there is no tenant Blast endpoint and no
// implicit tenant. Payload and response shapes are the contract
// in contracts/blast.ts, inside the usual {code, results}
// envelope (server #260): lists arrive as
// {results: {data, total, limit, offset}} and status carries
// gate_locked inside results — results() unwraps exactly that.
// Preview/create carry the sender pair (connection_id +
// device_id); preview also carries interval_seconds +
// scheduled_at (the proof binds pace + schedule), answers
// preview_token + draft_hash, and create sends preview_token
// back (round 3). Errors arrive as
// {code, message} and surface via toApiError — PREVIEW_STALE
// included.

const enc = encodeURIComponent;

export function getBlastStatus(tenantId: string): Promise<BlastStatus> {
  return results(http.get('/admin/blast/status', {params: {tenant_id: tenantId}}));
}

export async function listBlastDevices(tenantId: string): Promise<BlastDevice[]> {
  const data = await results<{devices: BlastDevice[]}>(
    http.get('/admin/blast/devices', {params: {tenant_id: tenantId}}),
  );
  return data?.devices ?? [];
}

export function previewBlast(
  tenantId: string,
  payload: BlastPreviewPayload,
): Promise<BlastPreview> {
  return results(
    http.post('/admin/blast/preview', payload, {params: {tenant_id: tenantId}}),
  );
}

export function createBlastCampaign(
  tenantId: string,
  payload: BlastCampaignPayload,
): Promise<BlastCampaign> {
  return results(
    http.post('/admin/blast/campaigns', payload, {params: {tenant_id: tenantId}}),
  );
}

// Paged list contract: {results: {data, total, limit, offset}}.
// Always send
// limit/offset — the UI pages with the returned total, never stops
// silently at a server cap.
export function listBlastCampaigns(
  tenantId: string,
  limit: number,
  offset: number,
): Promise<BlastPage<BlastCampaign>> {
  return results(
    http.get('/admin/blast/campaigns', {params: {tenant_id: tenantId, limit, offset}}),
  );
}

export function getBlastCampaign(
  tenantId: string,
  id: string,
  limit: number,
  offset: number,
): Promise<BlastCampaignDetail> {
  return results(
    http.get(`/admin/blast/campaigns/${enc(id)}`, {
      params: {tenant_id: tenantId, limit, offset},
    }),
  );
}

export function actionBlastCampaign(
  tenantId: string,
  id: string,
  action: BlastCampaignAction,
): Promise<BlastCampaign> {
  return results(
    http.post(`/admin/blast/campaigns/${enc(id)}/${action}`, undefined, {
      params: {tenant_id: tenantId},
    }),
  );
}

export function listBlastOptOuts(
  tenantId: string,
  limit: number,
  offset: number,
): Promise<BlastPage<BlastOptOut>> {
  return results(
    http.get('/admin/blast/opt-outs', {params: {tenant_id: tenantId, limit, offset}}),
  );
}

export function addBlastOptOut(tenantId: string, phone: string): Promise<BlastOptOut> {
  return results(
    http.post('/admin/blast/opt-outs', {phone}, {params: {tenant_id: tenantId}}),
  );
}

export async function deleteBlastOptOut(
  tenantId: string,
  phone: string,
): Promise<BlastOptOutRemoval> {
  try {
    return await results<BlastOptOutRemoval>(
      http.delete(`/admin/blast/opt-outs/${enc(phone)}`, {
        params: {tenant_id: tenantId},
      }),
    );
  } catch (err) {
    // 409 still-suppressed carries the honest outcome in results
    // (removed true = mixed removal, false = refusal, nothing
    // deleted) — surface it as a result, not a generic error.
    const apiErr = toApiError(err);
    const outcome = apiErr.results as Partial<BlastOptOutRemoval> | undefined;
    if (
      apiErr.code === 'BLAST_OPT_OUT_STILL_SUPPRESSED' &&
      typeof outcome?.removed === 'boolean' &&
      typeof outcome?.still_suppressed === 'boolean'
    ) {
      return outcome as BlastOptOutRemoval;
    }
    throw err;
  }
}
