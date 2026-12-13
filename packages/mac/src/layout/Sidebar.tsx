import { WorkspaceWithAgents } from './SubAgents.js';
import { useEffect, useRef, useState } from 'react';
import { overviewNews } from '@beluga/ui/workspace-models.js';
import { macTabs } from '../lib/go.js';
import { isPlanOwned } from '@beluga/core/plans/owner.js';
import { newShares } from '@beluga/core/store.js';
import { appDropScale } from '../chat/drop-model.js';
import { Icon } from '../components/Icon.js';
import { Badge, IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { inApp } from '../lib/boot.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { RoomRow, RoomSection } from '../dialogs/native/RoomPopover.js';
import { ChatsMenu } from './ChatsMenu.js';
import { Projects, ProjectsAddMenu } from './ProjectTree.js';
import { SharedProjects } from './SharedProjects.js';
import { useChatDrag } from './chat-drag.js';
import { rowHolders } from '@beluga/core/threads/holder.js';
import { WorkspaceRow } from './workspace-row.js';
import { ChatSelectionCount, SidebarChatSelection } from './chat-selection-view.js';
import { UnreadSection } from './UnreadSection.js';
import { CategorySections } from './CategorySections.js';
import { SnoozeCustomSheet } from './row-triage-actions.js';
import { Row, Section } from './sidebar-parts.js';
import { PlanRow } from './plan-row.js';
import { projectPlans } from './attention-model.js';
import { SidebarSearch } from './SidebarSearch.js';
import { ActivityRow } from '../claude-code/Live.js';
import { FriendsSection, GroupsSection } from '../network/NetworkSidebar.js';
import { RequestsNav } from '../gateway/RequestsNav.js';
import { WorkNav } from '../work/WorkNav.js';
import { PlansNav } from '../plans/PlansNav.js';
import { SentinelNav } from '../sentinel/SentinelNav.js';
import { InitiativesSection } from '../initiatives/InitiativesSection.js';
import { AssistantNav } from './AssistantNav.js';
import { LaterRows, laterOf, notLater, useLater } from './later-rows.js';
import { footerStatus } from '../views/room/connection-model.js';
import { WorktreesNav } from '../views/worktrees/WorktreesNav.js';
import { SelfBar } from '../network/StatusMenu.js';
import { UpdatePill } from '../components/UpdatePill.js';
import s from './Sidebar.module.css';
import { shortcutKeys } from '../lib/shortcuts.js';
import { CallPill } from '../call/CallLayer.js';
import { AppMenu, hasAppMenuButton } from './AppMenu.js';
import { LinuxWindowControls } from './LinuxWindowControls.js';
import { WebBack } from './WebBack.js';
import { UsagePeek } from './UsagePeek.js';

/**
 * The sidebar's top: Overview, then Work, Sentinel and Files. The rest are a click away without a row of their
 * own: Search in the toolbar (⇧⌘F), Usage at the sidebar's foot, the terminal in the right panel (⌘J),
 * folders friends share under Files (projects they share are in Projects); Activity and Requests show up only while there's something
 * in them. Everything is also in ⌘K and the Go menu (⌘1…7). The room's group chat is no place
 * here (BLG-871): it's the first of Channels while someone else is in the room.
 */

export { workspaceItems } from './workspace-row.js';

/**
 * Folders dragged from Finder onto the sidebar become projects (a git project, or a folder of
 * them). The Add Projects sheet takes drops itself while it's open.
 */
function useFolderDrop(): { ref: React.RefObject<HTMLElement | null>; over: boolean } {
  const api = useApi();
  const { ui } = useBeluga();
  const ref = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!inApp()) return;
    let off: (() => void) | undefined;
    let alive = true;
    const inside = (x: number, y: number): boolean => {
      const r = ref.current?.getBoundingClientRect();
      const scale = appDropScale();
      return !!r && x / scale >= r.left && x / scale <= r.right && y / scale >= r.top && y / scale <= r.bottom;
    };
    void import('../lib/file-drop.js').then(async ({ onFileDrop }) => {
      const un = await onFileDrop((p) => {
        if (ui.get().addProject) return setOver(false);
        if (p.type === 'leave') return setOver(false);
        const here = inside(p.position.x, p.position.y);
        if (p.type === 'drop') {
          setOver(false);
          if (here) for (const path of p.paths) void api.projects.add(path);
        } else setOver(here);
      });
      if (alive) off = un;
      else un();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return { ref, over };
}

export function Sidebar() {
  const actions = useActions();
  const drop = useFolderDrop();
  const { friendsSidebar } = usePrefs();
  // A chat's row picked up: what's carried, and the chat that would take it.
  const chatDrag = useChatDrag();
  // Only what the sidebar itself shows: drawn again when that changes, not on every streamed event (KLD-48).
  const macInChats = useApp((state) => state.prefs.yourMacInChats);
  const { tabs, liveChats, chatPlans, view, badges, categories } = useApp((state) => {
    const news = overviewNews(state);
    const fresh = newShares(state);
    const chats = state.projects.find((p) => !p.root);
    const badges: Partial<Record<string, { count: number; urgent?: boolean }>> = {
      files: { count: fresh },
      overview: { count: state.view.kind === 'overview' ? 0 : news.count, urgent: news.urgent },
    };
    return {
      tabs: macTabs(state),
      // A plan opened in a chat is that chat's row (as under a project). A thread has no row of its own here: it sits under its chat's row, which stands for it.
      liveChats: chats?.workspaces.filter((w) => !w.archived && !isPlanOwned(state, w.id) && !rowHolders(state).has(w.id)) ?? [],
      chatPlans: chats ? projectPlans(state, chats) : [],
      view: state.view,
      badges,
      categories: state.prefs.chatCategories,
    };
  }, sameDeep);
  const later = useLater();
  const overview = tabs.find((t) => t.kind === 'overview');
  const files = tabs.find((t) => t.kind === 'files');
  return (
    <SidebarChatSelection>
    {chatDrag}
    <nav ref={drop.ref} className={cx(s.sidebar, drop.over && s.dropping)} aria-label="Sidebar">
      <div className={s.titlebar} data-tauri-drag-region="deep">
        {/* The traffic lights' place; in a browser and on Windows, which show no menu bar, the menu bar's button (Settings and the rest). */}
        {!hasAppMenuButton() ? (
          <span className={s.trafficSpace} />
        ) : (
          <span className={s.appMenu}>
            <LinuxWindowControls />
            <AppMenu />
            <WebBack />
          </span>
        )}
        {/* Only the sidebar's own toggle up here: Usage is in the bar at the bottom. */}
        <span className={s.titleEnd}>
          <IconButton size="large" icon="sidebar" label="Hide sidebar" keys={shortcutKeys('toggle-sidebar')} onClick={() => setPrefs({ sidebar: false })} />
        </span>
      </div>
      <SidebarSearch>
      <div className={s.scroll}>
        <section className={s.section}>
          {/* Your Mac's chats are in Chats (the `yourMacInChats` proposal): no row of its own. */}
          {macInChats ? null : <AssistantNav />}
          <Row
            icon={<Icon name="grid" size={14} />}
            label={overview?.label ?? 'Overview'}
            detail={overview?.hint}
            selected={view.kind === 'overview'}
            onClick={() => actions.run({ type: 'view', view: { kind: 'overview' } })}
            trailing={badges.overview?.count ? <Badge count={badges.overview.count} urgent={badges.overview.urgent} /> : null}
          />
          {/* Work (Tasks, GitHub's issues and Actions in one row, BLG-197), Plans, then Sentinel and its Dashboard. */}
          <WorkNav />
          <PlansNav />
          <SentinelNav />
          {/* Files: folders friends share with you (over the network), and the room's (BLG-205). */}
          <Row
            icon={<Icon name="folder" size={14} />}
            label="Files"
            detail={files?.hint ?? 'Folders friends share with you'}
            selected={view.kind === 'files'}
            onClick={() => actions.run({ type: 'view', view: { kind: 'files' } })}
            trailing={badges.files?.count ? <Badge count={badges.files.count} /> : null}
          />
          <ActivityRow whenLive />
          <RequestsNav whenAny />
        </section>

        {categories ? (
          <CategorySections />
        ) : (
          <>
            <UnreadSection />

            <Section
              id="chats"
              title="Chats"
              action={
                <>
                  <ChatsMenu />
                  <IconButton icon="plus" label="New chat (not tied to a project)" onClick={() => actions.run({ type: 'new_chat', projectId: 'chats' })} />
                </>
              }
            >
              {chatPlans.map((plan) => <PlanRow key={plan.id} plan={plan} indent={0} />)}
              {/* A chat's threads and sub-agents fold under it, as in a project. */}
              {liveChats.filter((w) => notLater(later, w)).map((w) => (
                <WorkspaceWithAgents key={w.id} ws={w} indent={0} />
              ))}
              {/* Put off till later (Remind Me Later): folded at the bottom. */}
              <LaterRows list={laterOf(later, liveChats)} indent={0} foldKey="later:chats" />
              {liveChats.length || chatPlans.length ? null : <Row className={s.hintRow} icon={<Icon name="plus" size={13} />} label="Talk to your agent about anything" onClick={() => actions.run({ type: 'new_chat', projectId: 'chats' })} />}
            </Section>
          </>
        )}

        <InitiativesSection />

        <Section id="projects" title="Projects" action={<ProjectsAddMenu />}>
          <Projects />
          {/* Housekeeping for every project's worktrees: after the projects, out of the daily places above. */}
          <WorktreesNav />
        </Section>

        {/* What friends shared with you: a section each, "Ata's conversations", apart from your own. */}
        <SharedProjects />

        {friendsSidebar && (
          <>
            <FriendsSection />
            <GroupsSection />
          </>
        )}
      </div>
      </SidebarSearch>
      {/* Remind Me Later ▸ Custom…, from any row's menu, with the categories on or off. */}
      <SnoozeCustomSheet />
      {/* Below the lists, so the rows being Shift-clicked stay where they are as it opens. */}
      <ChatSelectionCount />
      {/* The call you're in, while you look at something else (BLG-706). */}
      <CallPill />
      <UpdatePill />
      {/* The bar at the bottom: you (and the room, in your status) and Usage at a glance. */}
      <Dock />
    </nav>
    </SidebarChatSelection>
  );
}

function Dock() {
  const netOn = useApp((st) => st.network.enabled && st.network.self !== undefined);
  const { friendsSidebar } = usePrefs();
  return (
    <div className={s.footer}>
      {friendsSidebar && (netOn ? <SelfBar extra={<RoomSection />} /> : <RoomFallback />)}
      <span className={cx(s.footerTools, !friendsSidebar && s.footerWide)}>
        <UsagePeek wide={!friendsSidebar} />
      </span>
    </div>
  );
}

function RoomFallback() {
  const status = useApp((st) => st.status);
  const people = useApp((st) => st.peers.length);
  // Your own room is "your room" ("4 people in your room"), never your name back to you.
  const room = useApp((st) => (st.self?.host ? 'your room' : st.room));
  const ready = useApp((st) => st.hosting?.phase === 'ready');
  const reconnecting = useApp((st) => st.connection?.state === 'reconnecting');
  return <RoomRow label={footerStatus({ status, room, people, ready, reconnecting }).label} />;
}
