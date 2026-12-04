// Default recurring jobs created for every new account (times are Africa/Lagos).
export const DEFAULT_SCHEDULES = [
  { name: "Morning discovery: find new Web3 projects", task_type: "discover", cron: "0 7 * * *", enabled: false,
    params: { limit: 15, pipeline: true, useInterests: true } },
  { name: "Check inboxes for replies", task_type: "sync_inbox", cron: "*/30 8-21 * * *", enabled: true, params: {} },
  { name: "Prepare follow-ups", task_type: "followups", cron: "0 10 * * 1-5", enabled: true, params: {} },
  { name: "Send approved messages in the sending window", task_type: "send_approved", cron: "*/15 9-18 * * 1-5", enabled: true, params: {} },
];

export const TASK_TYPE_LABELS: Record<string, string> = {
  discover: "Discover projects",
  research: "Research project",
  score: "Score opportunity",
  pitch: "Generate pitch",
  send: "Send message",
  send_approved: "Send approved messages",
  sync_inbox: "Check inboxes",
  followups: "Prepare follow-ups",
  pipeline: "Research → score → pitch",
  command: "AI command",
};
