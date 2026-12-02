import {
  addProjectItem,
  addWaveOptions,
  findPlan,
  readBlockerIds,
  readIssues,
  readProject,
  setWave,
  syncPlan,
} from './plan-graph-github.ts';
import { computeWaves, renderPlan } from './plan-graph-model.ts';

function main(): void {
  const { repositoryId, issues } = readIssues();
  const plan = findPlan(issues);
  const work = issues.filter(({ id }) => id !== plan?.id);
  const numbers = new Map(work.map(({ id, number }) => [id, number]));
  const ids = new Map(work.map(({ id, number }) => [number, id]));
  const graph = computeWaves(
    work.map((issue) => ({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      // Only edges between work issues in this repository belong in the public plan.
      blockedBy:
        issue.state === 'OPEN'
          ? readBlockerIds(issue)
              .map((id) => numbers.get(id))
              .filter((n) => n !== undefined)
          : [],
      statusColor: null,
    })),
  );

  const project = readProject();
  const existing = new Set(project.wave.options.map(({ name }) => name));
  const needed = [...new Set(graph.map(({ wave }) => String(wave)))].filter((name) => !existing.has(name));
  const options = needed.length ? addWaveOptions(project.wave, needed) : project.wave.options;
  const optionIds = new Map(options.map(({ name, id }) => [name, id]));
  let added = 0;
  let updated = 0;
  for (const issue of graph) {
    const id = ids.get(issue.number);
    const optionId = optionIds.get(String(issue.wave));
    if (!id || !optionId) throw new Error(`Missing issue or Wave ${issue.wave} option for #${issue.number}`);
    let item = project.items.get(id);
    if (!item) {
      item = addProjectItem(project.id, id);
      added++;
    }
    if (item.wave?.optionId !== optionId) {
      setWave(project.id, item.id, project.wave.id, optionId);
      updated++;
    }
    issue.statusColor = item.status?.color ?? null;
  }

  const result = syncPlan(repositoryId, plan?.id, renderPlan(graph));
  const actions = [result.created && 'created', result.changed && 'body updated', result.pinned && 'pinned'].filter(
    Boolean,
  );
  console.log(`Project: ${added} items added, ${needed.length} Wave options added, ${updated} Wave values updated.`);
  console.log(`Plan: ${actions.join(', ') || 'unchanged'}. ${result.url}`);
}

main();
