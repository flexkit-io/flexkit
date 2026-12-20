import { lazy, Suspense } from 'react';
import type { ComponentType, JSX } from 'react';
import {
  BookOpenText as BookOpenTextIcon,
  Bot as BotIcon,
  FileStack as FileStackIcon,
  Layout as LayoutIcon,
  SquarePlay as SquarePlayIcon,
  Waypoints as WaypointsIcon,
} from 'lucide-react';
import { Navigate } from 'react-router-dom';
import { Loading } from '../../ui/components/loading';
import type { AppOptions } from '../config/types';

const NavigateCompat = Navigate as unknown as ComponentType<{
  replace?: boolean;
  to: string;
}>;

/**
 * Wraps a lazily imported component in Suspense so each built-in app (and each of its routes)
 * is only downloaded when it is first rendered.
 */
function lazyElement(loader: () => Promise<{ default: ComponentType }>): JSX.Element {
  const Component = lazy(loader);

  return (
    <Suspense fallback={<Loading />}>
      <Component />
    </Suspense>
  );
}

// Desk
const deskRoot = lazyElement(() => import('../../apps/desk/root').then((m) => ({ default: m.Root })));
const deskList = lazyElement(() => import('../../apps/desk/list').then((m) => ({ default: m.List })));
const deskEditEntity = lazyElement(() =>
  import('../../apps/desk/edit-entity').then((m) => ({ default: m.EditEntity }))
);

// Asset Manager
const assetManagerRoot = lazyElement(() => import('../../apps/asset-manager/root').then((m) => ({ default: m.Root })));

// Knowledge
const knowledgeRoot = lazyElement(() => import('../../apps/knowledge/root').then((m) => ({ default: m.Root })));
const knowledgeList = lazyElement(() => import('../../apps/knowledge/list').then((m) => ({ default: m.List })));
const knowledgeSource = lazyElement(() => import('../../apps/knowledge/source').then((m) => ({ default: m.Source })));

// Graph
const graphRoot = lazyElement(() => import('../../apps/graph/root').then((m) => ({ default: m.Root })));

// Explorer
const explorerRoot = lazyElement(() => import('../../apps/explorer/root').then((m) => ({ default: m.Root })));

// AI
const aiRoot = lazyElement(() => import('../../apps/ai/root').then((m) => ({ default: m.Root })));
const aiPluginsPage = lazyElement(() => import('../../apps/ai/plugin-pages').then((m) => ({ default: m.PluginsPage })));
const aiInstalledPluginsPage = lazyElement(() =>
  import('../../apps/ai/plugin-pages').then((m) => ({ default: m.InstalledPluginsPage }))
);
const aiPluginDetailPage = lazyElement(() =>
  import('../../apps/ai/plugin-pages').then((m) => ({ default: m.PluginDetailPage }))
);
const aiAgentChatPage = lazyElement(() =>
  import('../../apps/ai/agent/chat-page').then((m) => ({ default: m.AgentChatPage }))
);
const aiAutomationsPage = lazyElement(() =>
  import('../../apps/ai/pages').then((m) => ({ default: m.AutomationsPage }))
);
const aiRunHistoryPage = lazyElement(() => import('../../apps/ai/pages').then((m) => ({ default: m.RunHistoryPage })));
const aiApprovalsPage = lazyElement(() => import('../../apps/ai/pages').then((m) => ({ default: m.ApprovalsPage })));
const aiActivityPage = lazyElement(() => import('../../apps/ai/pages').then((m) => ({ default: m.ActivityPage })));
const aiActivityItemPage = lazyElement(() =>
  import('../../apps/ai/pages').then((m) => ({ default: m.ActivityItemPage }))
);
const aiCreateAutomationPage = lazyElement(() =>
  import('../../apps/ai/pages').then((m) => ({ default: m.CreateAutomationPage }))
);
const aiAutomationDetailPage = lazyElement(() =>
  import('../../apps/ai/pages').then((m) => ({ default: m.AutomationDetailPage }))
);
const aiRunsPage = lazyElement(() => import('../../apps/ai/pages').then((m) => ({ default: m.RunsPage })));
const aiRunDetailPage = lazyElement(() => import('../../apps/ai/pages').then((m) => ({ default: m.RunDetailPage })));
const aiTemplatesPage = lazyElement(() =>
  import('../../apps/ai/template-pages').then((m) => ({ default: m.TemplatesPage }))
);
const aiTemplateDetailPage = lazyElement(() =>
  import('../../apps/ai/template-pages').then((m) => ({ default: m.TemplateDetailPage }))
);
const aiSkillsPage = lazyElement(() => import('../../apps/ai/skills-pages').then((m) => ({ default: m.SkillsPage })));
const aiCreateSkillPage = lazyElement(() =>
  import('../../apps/ai/skills-pages').then((m) => ({ default: m.CreateSkillPage }))
);
const aiSkillDetailPage = lazyElement(() =>
  import('../../apps/ai/skills-pages').then((m) => ({ default: m.SkillDetailPage }))
);
const aiLocalAgentsPage = lazyElement(() =>
  import('../../apps/ai/local-agents/page').then((m) => ({ default: m.LocalAgentsPage }))
);

export const builtInApps: AppOptions[] = [
  {
    name: 'ai',
    icon: <BotIcon strokeWidth={1.5} />,
    title: 'AI',
    component: aiRoot,
    routes: [
      { path: 'plugins', component: aiPluginsPage },
      { path: 'plugins/installed', component: aiInstalledPluginsPage },
      { path: 'plugins/:pluginId', component: aiPluginDetailPage },
      { path: 'templates', component: aiTemplatesPage },
      { path: 'templates/:templateName', component: aiTemplateDetailPage },
      {
        component: <NavigateCompat replace to="agent" />,
        path: '',
      },
      {
        component: aiAgentChatPage,
        path: 'agent',
      },
      {
        component: aiAgentChatPage,
        path: 'agent/chats/:chatId',
      },
      {
        component: aiAutomationsPage,
        path: 'automations',
      },
      {
        component: aiRunHistoryPage,
        path: 'runs',
      },
      {
        component: aiApprovalsPage,
        path: 'approvals',
      },
      {
        component: aiLocalAgentsPage,
        path: 'local-agents',
      },
      {
        component: aiActivityPage,
        path: 'activity',
      },
      {
        component: aiActivityItemPage,
        path: 'activity/:itemId',
      },
      {
        component: aiCreateAutomationPage,
        path: 'automations/new',
      },
      {
        component: aiAutomationDetailPage,
        path: 'automations/:automationId',
      },
      {
        component: aiRunsPage,
        path: 'automations/:automationId/runs',
      },
      {
        component: aiRunDetailPage,
        path: 'automations/:automationId/runs/:runId',
      },
      {
        component: aiSkillsPage,
        path: 'skills',
      },
      {
        component: aiCreateSkillPage,
        path: 'skills/new',
      },
      {
        component: aiSkillDetailPage,
        path: 'skills/:skillId',
      },
    ],
  },
  {
    name: 'desk',
    icon: <LayoutIcon strokeWidth={1.5} />,
    title: 'Desk',
    component: deskRoot,
    routes: [
      {
        path: 'list/:entity',
        component: deskList,
        children: [
          {
            path: 'edit/:id',
            component: deskEditEntity, // Not used, left here as an example of how to nest routes in apps
          },
        ],
      },
    ],
  },
  {
    name: 'asset-manager',
    icon: <FileStackIcon strokeWidth={1.5} />,
    title: 'Asset Manager',
    component: assetManagerRoot,
    routes: [],
  },
  {
    name: 'knowledge',
    icon: <BookOpenTextIcon strokeWidth={1.5} />,
    title: 'Knowledge',
    component: knowledgeRoot,
    routes: [
      {
        component: knowledgeList,
        path: '',
      },
      {
        component: knowledgeSource,
        path: ':sourceId',
      },
    ],
  },
  {
    name: 'graph',
    icon: <WaypointsIcon strokeWidth={1.5} />,
    title: 'Graph',
    component: graphRoot,
    routes: [],
  },
  {
    name: 'explorer',
    icon: <SquarePlayIcon strokeWidth={1.5} />,
    title: 'Explorer',
    component: explorerRoot,
    routes: [],
  },
];
