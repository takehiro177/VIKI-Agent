"""DictationSetup: the wire-facing facade over one GPU-free `PackInstaller` per in-app dictation
model (`voice_models.IN_APP_MODELS`), each running the setup child's ``dictation`` action.
`status()` lists every model in that order. `install()` and `cancel()` run under one
`asyncio.Lock`, and one model installs at a time: an install while any model is installing, or
after `close()`, is refused with ``dictation_busy``. It removes no model files.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol

from viki_agent.voice import voice_models, voice_pack
from viki_agent.voice.voice_pack_install import PackInstaller, PackRefused


class _Installer(Protocol):
    async def status(self) -> dict[str, Any]: ...
    async def install(self, *, repair: bool = False) -> None: ...
    async def cancel(self) -> None: ...
    async def close(self) -> None: ...


class DictationSetup:
    def __init__(self, installers: Mapping[str, _Installer], data_dir: Path) -> None:
        self._installers = installers
        self._data_dir = data_dir
        self._lock = asyncio.Lock()
        self._closed = False

    @classmethod
    def create(cls, data_dir: Path) -> DictationSetup:
        return cls(
            {
                model: PackInstaller(
                    data_dir,
                    is_installed=lambda d, m=model: voice_models.present(
                        voice_models.model_dir(d, m), voice_models.model_files(m)
                    ),
                    action=("dictation", "--model", model),
                    gpu=False,
                )
                for model in voice_models.IN_APP_MODELS
            },
            data_dir,
        )

    async def status(self) -> dict[str, Any]:
        models: list[dict[str, Any]] = []
        for model in voice_models.IN_APP_MODELS:
            installer = await self._installers[model].status()
            models.append(
                {
                    "model": model,
                    "state": installer["state"],
                    "error": installer["error"],
                    "progress": installer["progress"],
                    "download_bytes": sum(pin.size for pin in voice_models.model_files(model)),
                }
            )
        free = await asyncio.to_thread(voice_pack.free_bytes, self._data_dir)
        return {"models": models, "free_bytes": free}

    async def install(self, model: str) -> dict[str, Any]:
        installer = self._installers[model]
        async with self._lock:
            if self._closed:
                raise PackRefused("dictation_busy")
            for other in self._installers.values():
                if (await other.status())["state"] == "installing":
                    raise PackRefused("dictation_busy")
            if self._closed:  # close() began during a status read; its installer may be next
                raise PackRefused("dictation_busy")
            try:
                await installer.install()
            except PackRefused as exc:
                raise PackRefused("dictation_busy") from exc
            return await self.status()

    async def cancel(self) -> dict[str, Any]:
        # Under the lock, so a cancel sent while an install is starting ends that install.
        async with self._lock:
            for installer in self._installers.values():
                await installer.cancel()
            return await self.status()

    async def close(self) -> None:
        self._closed = True
        for installer in self._installers.values():
            await installer.close()
