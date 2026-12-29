import { PROJECT_TABS, type ProjectTab } from './types';

type TabKey = `project.tabs.${Exclude<ProjectTab, 'comments'>}`;

/** The console's project tabs, in its order, with `active` marked. */
export function projectTabs(t: (key: TabKey) => string, active: ProjectTab) {
  return PROJECT_TABS.filter((key) => key !== 'comments').map((key) => ({
    label: t(`project.tabs.${key}` as TabKey),
    active: key === active,
  }));
}
