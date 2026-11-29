export interface CannedResponse {
  id: number;
  title: string;
  body: string;
  created_by: number | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface CannedResponseInput {
  title: string;
  body: string;
}
