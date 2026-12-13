import {http, results} from '@/lib/http';
import type {PublicPlan, PublicTrial, SignupPayload, SignupResult} from '@/api/contracts/public';

export async function getPublicPlans(): Promise<PublicPlan[]> {
  const res = await http.get<{plans: PublicPlan[]}>('/public/plans');
  return Array.isArray(res.data?.plans) ? res.data.plans : [];
}

export async function getPublicTrial(): Promise<PublicTrial> {
  const res = await http.get<PublicTrial>('/public/trial');
  return res.data;
}

export function submitSignup(payload: SignupPayload): Promise<SignupResult> {
  return results(http.post('/public/signup', payload));
}
