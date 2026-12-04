import type { Tx } from "../db";
import { logActivity } from "../activity";
import { activeEvidence, loadProfile, loadProject, loadSettings, setProjectStatus } from "../data";
import { computeScore } from "./scoring";
import type { ResearchReport } from "./research";

export async function latestReport(tx: Tx, projectId: string) {
  const [r] = await tx<{ id: string; signals: Record<string, unknown>; report: ResearchReport; sources: unknown[]; ai_model: string | null; created_at: Date }[]>`
    select * from research_reports where project_id = ${projectId} order by created_at desc limit 1`;
  return r ?? null;
}

export async function runScore(tx: Tx, userId: string, projectId: string) {
  const project = await loadProject(tx, projectId);
  if (!project) throw new Error("Project not found");
  const [settings, profile, evidence, report] = await Promise.all([loadSettings(tx, userId), loadProfile(tx, userId), activeEvidence(tx, projectId), latestReport(tx, projectId)]);
  const contacts = await tx<{ email: string | null; telegram_chat_id: string | null; x_handle: string | null; is_business_contact: boolean }[]>`
    select email, telegram_chat_id, x_handle, is_business_contact from contacts where project_id = ${projectId} and not opted_out`;
  const r = report?.report;
  const result = computeScore({
    project, evidence, contacts, profile,
    signals: report?.signals && Object.keys(report.signals).length ? (report.signals as never) : null,
    ai: r && r.generated_by === "ai" ? { relevance: r.relevance, relevance_reason: r.relevance_reason, gaps: r.marketing_gaps } : null,
  }, settings);
  await tx`update projects set score = ${result.score}, priority = ${result.priority}, score_breakdown = ${tx.json(result.factors as never)}, scored_at = now(), updated_at = now() where id = ${projectId}`;
  if (["discovered", "researching"].includes(project.status) && result.priority !== "not_qualified") await setProjectStatus(tx, userId, projectId, "qualified", "ai", `Scored ${result.score}`);
  else if (project.status === "researching") await setProjectStatus(tx, userId, projectId, "discovered", "ai", `Scored ${result.score}: not qualified`);
  await logActivity(tx, userId, "ai", "project_scored", { entityType: "project", entityId: projectId, details: { score: result.score, priority: result.priority } });
  return result;
}
