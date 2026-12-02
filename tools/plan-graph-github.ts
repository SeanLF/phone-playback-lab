import { execFileSync } from 'node:child_process';
import type { Issue } from './plan-graph-model.ts';

const repo = { owner: 'SeanLF', name: 'phone-playback-lab' };
const projectNumber = 2;
const planTitle = 'Plan';

function graphql<T>(query: string, variables: Record<string, unknown>): T {
  const output = execFileSync('gh', ['api', 'graphql', '--hostname', 'github.com', '--input', '-'], {
    input: JSON.stringify({ query, variables }),
    encoding: 'utf8',
  });
  const { data } = JSON.parse(output) as { data: T };
  return data;
}

interface Connection<T> {
  nodes: (T | null)[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const pageInfo = 'pageInfo { hasNextPage endCursor }';

function* readPages<T>(fetch: (cursor: string | null) => Connection<T>, cursor: string | null = null): Generator<T> {
  for (;;) {
    const { nodes, pageInfo } = fetch(cursor);
    for (const node of nodes) if (node !== null) yield node;
    if (!pageInfo.hasNextPage) return;
    if (!pageInfo.endCursor || cursor === pageInfo.endCursor) throw new Error('Missing next GitHub page cursor');
    cursor = pageInfo.endCursor;
  }
}

interface ID {
  id: string;
}

interface GitHubIssue extends ID {
  number: number;
  title: string;
  state: Issue['state'];
  isPinned: boolean;
  viewerDidAuthor: boolean;
  blockedBy: Connection<ID>;
}

const blockerFields = `nodes { id } ${pageInfo}`;

export function readIssues() {
  const fetch = (cursor: string | null) =>
    graphql<{ repository: ID & { issues: Connection<GitHubIssue> } }>(
      `query($owner: String!, $name: String!, $cursor: String) {
        repository(owner: $owner, name: $name) {
          id
          issues(first: 100, after: $cursor) {
            nodes { id number title state isPinned viewerDidAuthor blockedBy(first: 100) { ${blockerFields} } }
            ${pageInfo}
          }
        }
      }`,
      { ...repo, cursor },
    ).repository;
  const first = fetch(null);
  const issues = [...readPages((cursor) => (cursor === null ? first : fetch(cursor)).issues)];
  return { repositoryId: first.id, issues };
}

export function readBlockerIds(issue: GitHubIssue): string[] {
  const blockers = readPages((cursor) => {
    if (cursor === null) return issue.blockedBy;
    return graphql<{ node: Pick<GitHubIssue, 'blockedBy'> }>(
      `query($id: ID!, $cursor: String!) {
        node(id: $id) { ... on Issue { blockedBy(first: 100, after: $cursor) { ${blockerFields} } } }
      }`,
      { id: issue.id, cursor },
    ).node.blockedBy;
  });
  return Array.from(blockers, ({ id }) => id);
}

interface WaveOption extends ID {
  name: string;
  description: string;
  color: string;
}

interface WaveField extends ID {
  options: WaveOption[];
}

interface ProjectItem extends ID {
  content: ID | null;
  wave: { optionId: string } | null;
  status: { color: string } | null;
}

const waveField = '... on ProjectV2SingleSelectField { id options { id name description color } }';
const itemFields = `id
  content { ... on Issue { id } }
  wave: fieldValueByName(name: "Wave") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
  status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { color } }`;

export function readProject() {
  const fetch = (cursor: string | null) =>
    graphql<{ user: { projectV2: ID & { wave: WaveField | null; items: Connection<ProjectItem> } } }>(
      `query($owner: String!, $number: Int!, $cursor: String) {
        user(login: $owner) {
          projectV2(number: $number) {
            id
            wave: field(name: "Wave") { ${waveField} }
            items(first: 100, after: $cursor) { nodes { ${itemFields} } ${pageInfo} }
          }
        }
      }`,
      { owner: repo.owner, number: projectNumber, cursor },
    ).user.projectV2;
  const first = fetch(null);
  if (!first.wave?.id) throw new Error('Project 2 needs a single-select field named Wave');
  const items = new Map<string, ProjectItem>();
  for (const item of readPages((cursor) => (cursor === null ? first : fetch(cursor)).items)) {
    if (item.content?.id) items.set(item.content.id, item);
  }
  return { id: first.id, wave: first.wave, items };
}

export function addWaveOptions(field: WaveField, names: string[]): WaveOption[] {
  const options = [...field.options, ...names.map((name) => ({ name, color: 'GRAY', description: '' }))];
  // This mutation replaces the option list. Passing each existing ID preserves its item assignments.
  return graphql<{ updateProjectV2Field: { projectV2Field: WaveField } }>(
    `mutation($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
      updateProjectV2Field(input: {fieldId: $fieldId, singleSelectOptions: $options}) {
        projectV2Field { ${waveField} }
      }
    }`,
    { fieldId: field.id, options },
  ).updateProjectV2Field.projectV2Field.options;
}

export function addProjectItem(projectId: string, contentId: string): ProjectItem {
  return graphql<{ addProjectV2ItemById: { item: ProjectItem } }>(
    `mutation($projectId: ID!, $contentId: ID!) {
      addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) { item { ${itemFields} } }
    }`,
    { projectId, contentId },
  ).addProjectV2ItemById.item;
}

export function setWave(projectId: string, itemId: string, fieldId: string, optionId: string): void {
  graphql(
    `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
      updateProjectV2ItemFieldValue(input: {
        projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: {singleSelectOptionId: $optionId}
      }) { projectV2Item { id } }
    }`,
    { projectId, itemId, fieldId, optionId },
  );
}

// Only a Plan issue this account opened: the repo is public, so anyone can open an issue titled "Plan",
// and the tool rewrites and pins the one it finds.
export function findPlan(issues: readonly GitHubIssue[]) {
  const plans = issues.filter(({ title, viewerDidAuthor }) => title === planTitle && viewerDidAuthor);
  const pinned = plans.filter(({ isPinned }) => isPinned);
  const candidates = pinned.length ? pinned : plans.filter(({ state }) => state === 'OPEN');
  if (candidates.length > 1) throw new Error('Multiple candidate issues titled Plan');
  return candidates[0];
}

interface Plan extends ID {
  body: string;
  url: string;
  isPinned: boolean;
}

const planFields = 'id body url isPinned';

export function syncPlan(repositoryId: string, planId: string | undefined, body: string) {
  const saved = planId
    ? graphql<{ node: Plan }>(`query($id: ID!) { node(id: $id) { ... on Issue { ${planFields} } } }`, {
        id: planId,
      }).node
    : graphql<{ createIssue: { issue: Plan } }>(
        `mutation($repositoryId: ID!, $title: String!, $body: String!) {
          createIssue(input: {repositoryId: $repositoryId, title: $title, body: $body}) { issue { ${planFields} } }
        }`,
        { repositoryId, title: planTitle, body },
      ).createIssue.issue;

  const changed = saved.body !== body;
  if (changed) {
    graphql(
      `mutation($id: ID!, $body: String!) {
        updateIssue(input: {id: $id, body: $body}) { issue { id } }
      }`,
      { id: saved.id, body },
    );
  }
  if (!saved.isPinned) {
    graphql(`mutation($id: ID!) { pinIssue(input: {issueId: $id}) { issue { id } } }`, { id: saved.id });
  }
  return { url: saved.url, created: !planId, changed, pinned: !saved.isPinned };
}
