import {http, results} from '@/lib/http';
import type {
  BlastCampaign,
  BlastCampaignAction,
  BlastCampaignDetail,
  BlastCampaignPayload,
  BlastOptOut,
  BlastPage,
  BlastPreview,
  BlastPreviewPayload,
  BlastStatus,
} from '@/api/contracts/blast';

const enc = encodeURIComponent;

export function getBlastStatus(): Promise<BlastStatus> {
  return results(http.get('/blast/status'));
}

export function previewBlast(payload: BlastPreviewPayload): Promise<BlastPreview> {
  return results(http.post('/blast/preview', payload));
}

export function createBlastCampaign(payload: BlastCampaignPayload): Promise<BlastCampaign> {
  return results(http.post('/blast/campaigns', payload));
}

// Paged list contract: {data, total, limit, offset} inside the
// usual {code, results} envelope. Always send limit/offset — the
// UI pages with the returned total, never stops silently at a
// server cap.
export function listBlastCampaigns(
  limit: number,
  offset: number,
): Promise<BlastPage<BlastCampaign>> {
  return results(http.get('/blast/campaigns', {params: {limit, offset}}));
}

export function getBlastCampaign(
  id: string,
  limit: number,
  offset: number,
): Promise<BlastCampaignDetail> {
  return results(http.get(`/blast/campaigns/${enc(id)}`, {params: {limit, offset}}));
}

export function actionBlastCampaign(
  id: string,
  action: BlastCampaignAction,
): Promise<BlastCampaign> {
  return results(http.post(`/blast/campaigns/${enc(id)}/${action}`));
}

export function listBlastOptOuts(
  limit: number,
  offset: number,
): Promise<BlastPage<BlastOptOut>> {
  return results(http.get('/blast/opt-outs', {params: {limit, offset}}));
}

export function addBlastOptOut(phone: string): Promise<BlastOptOut> {
  return results(http.post('/blast/opt-outs', {phone}));
}

export async function deleteBlastOptOut(phone: string): Promise<void> {
  await http.delete(`/blast/opt-outs/${enc(phone)}`);
}
