import type { ReactElement } from "react";
import { OrganizedSessionMenu } from "./OrganizedSessionMenu";
import type { SessionArchive, SessionOrganization } from "./SessionList";
import type { TestWait } from "./useTestWaits";

export interface SessionMenuProps {
  sessionId: string;
  organization: SessionOrganization;
  archive: SessionArchive;
  /** In place of the plain toggles, for a list that also moves the focus. */
  onPin?: () => void;
  onArchive?: () => void;
  /** Only for a chat this app holds. */
  onStop?: () => void;
  onFork?: () => void;
  onClose?: () => void;
  testWait?: TestWait;
}

/** A chat's ⋯ menu: the same actions wherever its row is, in the dated list or in Live now. */
export function SessionMenu({
  sessionId: id,
  organization,
  archive,
  onPin,
  onArchive,
  ...held
}: SessionMenuProps): ReactElement {
  const { onUnread, onColor, onNewWindow, onExport, onOpenTerminal } = organization;
  const newChatHere = organization.newChatHere?.(id) ?? null;
  return (
    <OrganizedSessionMenu
      sessionId={id}
      pinned={organization.isPinned(id)}
      archived={archive.isArchived(id)}
      pending={organization.pending.has(id)}
      onRename={() => organization.onRename(id)}
      onPin={onPin ?? (() => organization.onPin(id))}
      onArchive={onArchive ?? (() => archive.onToggle(id))}
      unread={organization.unreadOf?.(id) ?? false}
      color={organization.colorOf?.(id) ?? null}
      newWindowPending={organization.newWindowPending?.has(id) ?? false}
      newWindowError={organization.newWindowErrorOf?.(id) ?? null}
      {...(onUnread ? { onUnread: () => onUnread(id) } : {})}
      {...(onColor ? { onColor: (color) => onColor(id, color) } : {})}
      {...(onNewWindow ? { onNewWindow: () => onNewWindow(id) } : {})}
      {...(onExport ? { onExport: () => onExport(id) } : {})}
      {...(onOpenTerminal && organization.canOpenTerminal?.(id)
        ? { onOpenTerminal: () => onOpenTerminal(id) }
        : {})}
      {...(newChatHere ? { newChatHere } : {})}
      {...held}
    />
  );
}
