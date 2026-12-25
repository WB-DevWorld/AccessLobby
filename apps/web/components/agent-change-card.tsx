import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { DataRow, SurfaceCard } from '@/components/ui';
import { personAgentsPage, type AgentChange } from '@/lib/agent-permissions';

/** MID-005. One change an AI agent wants to make for the person. Yes and no look equal; neither is chosen in advance. */
export function AgentChangeCard({ change, named = false }: { change: AgentChange; named?: boolean }) {
  return <SurfaceCard title={named ? `${change.agent.name} asks to change something` : 'It asks to change something'}>
    <blockquote className="agent-change-words">{change.summary}</blockquote>
    <p>These are the agent’s own words. Say yes only if this is what you want.</p>
    <dl><DataRow label="In">{change.application.name}</DataRow><DataRow label="Answer before"><LocalTime value={change.answerBy} /></DataRow></dl>
    <ActionForm className="context-form" action={`${personAgentsPage}/action`} method="post" pendingLabel="Saving…">
      <input type="hidden" name="intent" value="answer" /><input type="hidden" name="agentId" value={change.agent.id} /><input type="hidden" name="changeId" value={change.id} />
      <div className="decision-actions"><button className="button button-secondary" type="submit" name="answer" value="allowed">Yes, this change</button>
        <button className="button button-secondary" type="submit" name="answer" value="refused">No</button></div>
    </ActionForm>
  </SurfaceCard>;
}
