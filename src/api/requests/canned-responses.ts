import {http, results} from '@/lib/http';
import type {CannedResponse, CannedResponseInput} from '@/api/contracts/canned-responses';

export function listCannedResponses(): Promise<CannedResponse[]> {
  return results(http.get('/canned-responses'));
}

export function createCannedResponse(payload: CannedResponseInput): Promise<CannedResponse> {
  return results(http.post('/canned-responses', payload));
}

export function updateCannedResponse(
  id: number,
  payload: Partial<CannedResponseInput>,
): Promise<CannedResponse> {
  return results(http.put(`/canned-responses/${id}`, payload));
}

export function deleteCannedResponse(id: number): Promise<{id: number}> {
  return results(http.delete(`/canned-responses/${id}`));
}
