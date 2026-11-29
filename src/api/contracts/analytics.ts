export interface AnalyticsOverview {
  /** Riyadh calendar date the numbers cover, YYYY-MM-DD. */
  day: string;
  openChats: number;
  waitingChats: number;
  closedToday: number;
  messagesReceivedToday: number;
  messagesSentToday: number;
}

export interface AgentAnalyticsRow {
  userId: number;
  username: string;
  displayName: string;
  assignedNow: number;
  closedToday: number;
}
