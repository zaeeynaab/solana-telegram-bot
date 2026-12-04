"use server";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, str } from "@/lib/action";
import { enqueueTask } from "@/lib/tasks";

export async function runCommand(fd: FormData) {
  const user = await requireUser();
  const text = str(fd, "text").slice(0, 2000);
  if (text.length < 3) back("/command", "Type an instruction first.", true);
  await withUser(user.id, async (tx) => {
    const [c] = await tx<{ id: string }[]>`insert into commands (user_id, text) values (${user.id}, ${text}) returning id`;
    await enqueueTask(tx, user.id, "command", {}, { commandId: c.id });
    await logActivity(tx, user.id, "user", "command_submitted", { entityType: "command", entityId: c.id, details: { text } });
  });
  back("/command", "Got it. Working on it now.");
}

export async function answerClarification(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "commandId");
  const answer = str(fd, "answer").slice(0, 1000);
  if (!answer) back("/command", "Type an answer.", true);
  await withUser(user.id, async (tx) => {
    const [old] = await tx<{ text: string; clarification: string }[]>`select text, clarification from commands where id = ${id}`;
    const text = `${old.text}\n(Question: ${old.clarification} Answer: ${answer})`;
    await tx`update commands set status = 'cancelled' where id = ${id}`;
    const [c] = await tx<{ id: string }[]>`insert into commands (user_id, text) values (${user.id}, ${text}) returning id`;
    await enqueueTask(tx, user.id, "command", {}, { commandId: c.id });
  });
  back("/command", "Thanks. Continuing with your answer.");
}

export async function cancelCommand(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "commandId");
  await withUser(user.id, async (tx) => {
    await tx`update tasks set status = 'cancelled', finished_at = now() where command_id = ${id} and status = 'queued'`;
    await tx`update commands set status = 'cancelled', finished_at = now() where id = ${id} and status in ('planning','running','needs_clarification')`;
    await logActivity(tx, user.id, "user", "command_cancelled", { entityType: "command", entityId: id });
  });
  back("/command", "Cancelled. Steps already running will finish; queued steps were stopped.");
}
