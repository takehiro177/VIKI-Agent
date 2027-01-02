"""Codex's chats in one launch: the threads this app bound, read through the app-server."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Unpack

from viki_agent.conversations.codex import CodexConversations
from viki_agent.drivers import own_chats
from viki_agent.drivers.codex import DEFAULT_CODEX_MODE
from viki_agent.drivers.codex.driver import CodexDriver
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.codex.transport import find_cli as find_codex_cli
from viki_agent.drivers.own_chats import OpenOptions, OwnChats, OwnServices, OwnStart, Scope
from viki_agent.session import FolderResolver, RootResolver, SessionActor, SessionManager
from viki_agent.storage import ProviderSessionRow


class CodexChats(OwnChats):
    def __init__(self, history: CodexConversations, services: OwnServices) -> None:
        super().__init__(CODEX, history, services)

    def open(self, binding: ProviderSessionRow, **how: Unpack[OpenOptions]) -> SessionActor:
        return open_codex(
            self._services.manager, binding, home=self._services.data_dir / "codex", **how
        )


def open_codex(
    manager: SessionManager,
    binding: ProviderSessionRow,
    *,
    root: RootResolver,
    home: Path,
    folders: FolderResolver | None = None,
    mode: str = DEFAULT_CODEX_MODE,
    resolve_scope: Callable[[str], Awaitable[Scope]] | None = None,
    profile: bool = False,
    worker: bool = False,
    reader: bool = False,
) -> SessionActor:
    """Attach a committed Codex binding with its own admitted root and driver. `reader`: a
    worker that only reads, whose `root` puts its copy in place before each start and turn."""

    def driver(start: OwnStart) -> CodexDriver:
        return CodexDriver(
            start.cli,
            start.cwd,
            home=home,
            model=start.model,
            effort=start.effort,
            thread_id=start.thread_id,
            save_thread=start.save_thread,
            read_image=start.read_image,
            emit=start.emit,
            mode=start.mode,
            worker=start.worker,
            reader=start.reader,
            bot_prompt=start.bot_prompt,
            additional_roots=start.additional_roots,
            check_roots=start.check_roots,
            app_tools=start.app_tools,
            **({"guard": start.guard} if start.guard is not None else {}),
        )

    return own_chats.open_own(
        CODEX,
        manager,
        binding,
        find_cli=lambda: find_codex_cli(),
        driver=driver,
        root=root,
        folders=folders,
        mode=mode,
        resolve_scope=resolve_scope,
        profile=profile,
        worker=worker,
        reader=reader,
    )
