import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import {
  APP_ID,
  APP_ORIGIN,
  allowsPermissionCheck,
  allowsPermissionRequest,
  contextMenuTemplate,
  isAppUrl,
  menuTemplate,
  sandboxOff,
  spellcheckOn,
  windowOptions,
} from "../policy.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = join(here, "..");

test("isAppUrl accepts only the app origin, credential-free", () => {
  assert.equal(isAppUrl("http://127.0.0.1:8765/", APP_ORIGIN), true);
  assert.equal(isAppUrl("http://127.0.0.1:8765/anything?x=1#y", APP_ORIGIN), true);
  assert.equal(isAppUrl("http://127.0.0.1:9999/", APP_ORIGIN), false, "another port");
  assert.equal(isAppUrl("http://localhost:8765/", APP_ORIGIN), false, "another host");
  assert.equal(isAppUrl("https://127.0.0.1:8765/", APP_ORIGIN), false, "https, not http");
  assert.equal(isAppUrl("file:///etc/passwd", APP_ORIGIN), false, "file: URL");
  assert.equal(
    isAppUrl("blob:http://127.0.0.1:8765/9c33b65e-0b22-4c37-9f1a-9b6b6f1f2b3a", APP_ORIGIN),
    false,
    "blob: URL reporting the app's origin",
  );
  assert.equal(isAppUrl("data:text/html,x", APP_ORIGIN), false, "data: URL");
  assert.equal(
    isAppUrl("filesystem:http://127.0.0.1:8765/temporary/x", APP_ORIGIN),
    false,
    "filesystem: URL",
  );
  assert.equal(isAppUrl(undefined, APP_ORIGIN), false, "missing URL");
  assert.equal(isAppUrl("not a url", APP_ORIGIN), false, "unparseable");
  assert.equal(isAppUrl("http://user@127.0.0.1:8765/", APP_ORIGIN), false, "embedded username");
  assert.equal(
    isAppUrl("http://user:pass@127.0.0.1:8765/", APP_ORIGIN),
    false,
    "embedded username and password",
  );
});

test('sandboxOff is true only for an exact true from hasSwitch("no-sandbox")', () => {
  assert.equal(
    sandboxOff(() => true),
    true,
  );
  assert.equal(
    sandboxOff(() => false),
    false,
  );
  assert.equal(
    sandboxOff(() => undefined),
    false,
  );
  assert.equal(
    sandboxOff(() => 1),
    false,
    "a truthy non-boolean must not count",
  );
  assert.equal(
    sandboxOff(() => "true"),
    false,
    "a truthy string must not count",
  );
});

test('sandboxOff asks hasSwitch for "no-sandbox"', () => {
  const asked = [];
  sandboxOff((name) => {
    asked.push(name);
    return false;
  });
  assert.deepEqual(asked, ["no-sandbox"]);
});

const OTHER_PORT = "http://127.0.0.1:9999/";
const SAME_HOST_NAME = "http://localhost:8765/";
const HTTPS = "https://127.0.0.1:8765/";
const FILE_URL = "file:///etc/passwd";

const grantedOnAppOrigin = ["notifications", "clipboard-sanitized-write"];

for (const permission of grantedOnAppOrigin) {
  test(`allowsPermissionRequest grants ${permission} on the app origin`, () => {
    assert.equal(
      allowsPermissionRequest(permission, { requestingUrl: "http://127.0.0.1:8765/" }, APP_ORIGIN),
      true,
    );
  });

  for (const [label, url] of [
    ["another port", OTHER_PORT],
    ["localhost:8765", SAME_HOST_NAME],
    ["https", HTTPS],
    ["file:", FILE_URL],
    ["a missing URL", undefined],
  ]) {
    test(`allowsPermissionRequest refuses ${permission} on ${label}`, () => {
      assert.equal(allowsPermissionRequest(permission, { requestingUrl: url }, APP_ORIGIN), false);
    });
  }
}

for (const permission of [
  "geolocation",
  "clipboard-read",
  "display-capture",
  "hid",
  "usb",
  "serial",
  "unknown-permission",
]) {
  test(`allowsPermissionRequest refuses ${permission} even on the app origin`, () => {
    assert.equal(
      allowsPermissionRequest(permission, { requestingUrl: "http://127.0.0.1:8765/" }, APP_ORIGIN),
      false,
    );
  });
}

const mediaRows = [
  ["audio", ["audio"], true],
  ["video", ["video"], false],
  ["both audio and video", ["audio", "video"], false],
  ["empty", [], false],
  ["an unknown type", ["screen"], false],
];

for (const [label, mediaTypes, expected] of mediaRows) {
  test(`allowsPermissionRequest media ${label} on the app origin is ${expected}`, () => {
    assert.equal(
      allowsPermissionRequest(
        "media",
        { requestingUrl: "http://127.0.0.1:8765/", mediaTypes },
        APP_ORIGIN,
      ),
      expected,
    );
  });
}

// Electron 45 reports a screen, window or tab capture as `display-capture`, with the media types
// it asks for. Audio alone must not pass there the way the microphone does under `media`.
for (const mediaTypes of [["video"], ["audio"], ["audio", "video"], []]) {
  test(`allowsPermissionRequest refuses display-capture of [${mediaTypes}] on the app origin`, () => {
    assert.equal(
      allowsPermissionRequest(
        "display-capture",
        { requestingUrl: "http://127.0.0.1:8765/", mediaTypes },
        APP_ORIGIN,
      ),
      false,
    );
  });
}

test("allowsPermissionRequest refuses media audio off the app origin", () => {
  assert.equal(
    allowsPermissionRequest(
      "media",
      { requestingUrl: OTHER_PORT, mediaTypes: ["audio"] },
      APP_ORIGIN,
    ),
    false,
  );
});

test("allowsPermissionRequest refuses media audio from a blob URL reporting the app's origin", () => {
  assert.equal(
    allowsPermissionRequest(
      "media",
      {
        requestingUrl: "blob:http://127.0.0.1:8765/9c33b65e-0b22-4c37-9f1a-9b6b6f1f2b3a",
        mediaTypes: ["audio"],
      },
      APP_ORIGIN,
    ),
    false,
  );
});

for (const permission of grantedOnAppOrigin) {
  test(`allowsPermissionCheck grants ${permission} on the app origin`, () => {
    assert.equal(
      allowsPermissionCheck(permission, "http://127.0.0.1:8765/", undefined, APP_ORIGIN),
      true,
    );
  });

  test(`allowsPermissionCheck grants ${permission} with a trailing slash`, () => {
    assert.equal(
      allowsPermissionCheck(permission, "http://127.0.0.1:8765/", undefined, APP_ORIGIN),
      true,
    );
  });

  for (const [label, origin] of [
    ["another port", OTHER_PORT],
    ["localhost:8765", SAME_HOST_NAME],
    ["https", HTTPS],
    ["file:", FILE_URL],
    ["a missing URL", undefined],
  ]) {
    test(`allowsPermissionCheck refuses ${permission} on ${label}`, () => {
      assert.equal(allowsPermissionCheck(permission, origin, undefined, APP_ORIGIN), false);
    });
  }
}

for (const permission of [
  "geolocation",
  "clipboard-read",
  "display-capture",
  "hid",
  "usb",
  "serial",
  "unknown-permission",
]) {
  test(`allowsPermissionCheck refuses ${permission} even on the app origin`, () => {
    assert.equal(
      allowsPermissionCheck(permission, "http://127.0.0.1:8765/", undefined, APP_ORIGIN),
      false,
    );
  });
}

const mediaCheckRows = [
  ["audio", "audio", true],
  ["video", "video", false],
  ["unknown", "unknown", false],
  ["missing", undefined, false],
];

for (const [label, mediaType, expected] of mediaCheckRows) {
  test(`allowsPermissionCheck media ${label} on the app origin is ${expected}`, () => {
    assert.equal(
      allowsPermissionCheck("media", "http://127.0.0.1:8765/", { mediaType }, APP_ORIGIN),
      expected,
    );
  });
}

test("allowsPermissionCheck refuses media audio off the app origin", () => {
  assert.equal(
    allowsPermissionCheck("media", OTHER_PORT, { mediaType: "audio" }, APP_ORIGIN),
    false,
  );
});

test("spellcheckOn is true only on darwin", () => {
  assert.equal(spellcheckOn("darwin"), true);
  assert.equal(spellcheckOn("win32"), false);
  assert.equal(spellcheckOn("linux"), false);
});

test("windowOptions matches the hardened contract exactly", () => {
  assert.deepEqual(windowOptions({ devTools: false, spellcheck: true }), {
    width: 1440,
    height: 900,
    title: "",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(DESKTOP_ROOT, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      accessibleTitle: "VIKI Agent",
      spellcheck: true,
      devTools: false,
    },
  });
});

test("only the app page gets a function for the path of a supplied File", () => {
  const source = readFileSync(
    windowOptions({ devTools: false, spellcheck: false }).webPreferences.preload,
    "utf8",
  );
  const file = {};
  for (const origin of [APP_ORIGIN, OTHER_PORT, "null"]) {
    const exposed = {};
    runInNewContext(source, {
      location: { origin },
      require(name) {
        assert.equal(name, "electron");
        return {
          contextBridge: {
            exposeInMainWorld: (key, value) => {
              exposed[key] = value;
            },
          },
          webUtils: { getPathForFile: (given) => (given === file ? "/picked" : "") },
        };
      },
    });
    if (origin === APP_ORIGIN) {
      assert.deepEqual(Object.keys(exposed), ["vikiFilePath"]);
      assert.equal(exposed.vikiFilePath(file), "/picked");
      assert.equal(exposed.vikiFilePath({}), "");
    } else assert.deepEqual(exposed, {});
  }
});

test("windowOptions includes icon only when given", () => {
  assert.equal("icon" in windowOptions({ devTools: false, spellcheck: false }), false);
  assert.equal(
    windowOptions({ icon: "icon.ico", devTools: true, spellcheck: false }).icon,
    "icon.ico",
  );
});

test("menuTemplate on darwin starts with appMenu and ends with windowMenu", () => {
  const template = menuTemplate({ platform: "darwin", packaged: false });
  assert.equal(template[0].role, "appMenu");
  assert.equal(template[1].role, "editMenu");
  assert.equal(template.at(-1).role, "windowMenu");
});

test("menuTemplate on win32 and linux has no appMenu", () => {
  for (const platform of ["win32", "linux"]) {
    const template = menuTemplate({ platform, packaged: false });
    assert.equal(template[0].role, "editMenu");
    assert.equal(
      template.some((item) => item.role === "appMenu"),
      false,
    );
  }
});

test("menuTemplate View submenu includes toggleDevTools only when unpackaged", () => {
  const dev = menuTemplate({ platform: "win32", packaged: false }).find(
    (item) => item.label === "View",
  );
  const roles = dev.submenu.map((item) => item.role ?? item.type);
  assert.deepEqual(roles, [
    "reload",
    "resetZoom",
    "zoomIn",
    "zoomOut",
    "separator",
    "togglefullscreen",
    "toggleDevTools",
  ]);

  const packaged = menuTemplate({ platform: "win32", packaged: true }).find(
    (item) => item.label === "View",
  );
  const packagedRoles = packaged.submenu.map((item) => item.role ?? item.type);
  assert.deepEqual(packagedRoles, [
    "reload",
    "resetZoom",
    "zoomIn",
    "zoomOut",
    "separator",
    "togglefullscreen",
  ]);
});

test("contextMenuTemplate is empty when nothing applies", () => {
  assert.deepEqual(
    contextMenuTemplate({}, () => {}),
    [],
  );
});

test("contextMenuTemplate offers dictionary suggestions with a trailing separator", () => {
  const clicked = [];
  const template = contextMenuTemplate(
    { dictionarySuggestions: ["teh", "the"], isEditable: true, editFlags: {} },
    (s) => clicked.push(s),
  );
  assert.equal(template[0].label, "teh");
  assert.equal(template[1].label, "the");
  assert.equal(template[2].type, "separator");
  template[0].click();
  assert.deepEqual(clicked, ["teh"]);
});

test("contextMenuTemplate on editable text offers cut/copy/paste/selectAll per editFlags", () => {
  const template = contextMenuTemplate(
    {
      isEditable: true,
      editFlags: {
        canCut: false,
        canCopy: true,
        canPaste: true,
        canSelectAll: false,
      },
    },
    () => {},
  );
  assert.deepEqual(template, [
    { role: "cut", enabled: false },
    { role: "copy", enabled: true },
    { role: "paste", enabled: true },
    { role: "selectAll", enabled: false },
  ]);
});

test("contextMenuTemplate on non-editable selected text offers only copy", () => {
  assert.deepEqual(
    contextMenuTemplate({ isEditable: false, selectionText: "hello" }, () => {}),
    [{ role: "copy" }],
  );
});

test("contextMenuTemplate on non-editable empty selection offers nothing", () => {
  assert.deepEqual(
    contextMenuTemplate({ isEditable: false, selectionText: "" }, () => {}),
    [],
  );
});

const pkg = JSON.parse(readFileSync(join(DESKTOP_ROOT, "package.json"), "utf8"));

test("package.json pins exactly two devDependencies and one dependency", () => {
  assert.deepEqual(pkg.devDependencies, { electron: "45.8.2", "electron-builder": "26.18.1" });
  assert.deepEqual(pkg.dependencies, { "electron-updater": "6.8.11" });
});

test("the licence table reviews exactly the pinned electron and electron-builder", () => {
  // reviewProblems never checks an `extra:` row for staleness, so an old row would ship unnoticed.
  const table = JSON.parse(readFileSync(join(DESKTOP_ROOT, "build", "licences.json"), "utf8"));
  for (const [name, version] of Object.entries(pkg.devDependencies)) {
    const rows = Object.entries(table.components).filter(([key]) =>
      key.startsWith(`extra:${name}@`),
    );
    assert.deepEqual(
      rows.map(([key]) => key),
      [`extra:${name}@${version}`],
    );
    assert.ok(rows[0][1].note.includes(version), `${name}'s note names ${version}`);
  }
});

test("package.json pins the reviewed packaging dependency overrides", () => {
  assert.deepEqual(pkg.overrides, {
    "cross-spawn@>=7.0.0 <7.1.2": "7.1.2",
    "@electron/asar@3": "4.3.4",
    "minimatch@>=3.0.0 <11.0.31": "11.0.31",
    "tar@>=7.0.0 <8.2.3": "8.2.3",
    "plist@<5.0.1": "5.2.2",
    "semver@>=7.0.0 <7.8.6": "7.8.6",
  });
});

test("the builder uses a single, build-only brace-expansion through minimatch", () => {
  // Older minimatch calls require("brace-expansion") directly. Version 5 exports an object.
  // ASAR 4 uses the named minimatch API. The old dir-compare filter API is confined to
  // universal macOS builds, which build.test.mjs excludes from the native targets.
  const { packages } = JSON.parse(readFileSync(join(DESKTOP_ROOT, "package-lock.json"), "utf8"));
  const expansions = Object.entries(packages)
    .filter(([path]) => path.endsWith("node_modules/brace-expansion"))
    .map(([, pkg]) => [pkg.version, pkg.dev]);
  assert.deepEqual(expansions, [["5.1.6", true]]);
  assert.equal(packages["node_modules/minimatch"].dependencies["brace-expansion"], "^5.1.6");
});

test("the tar override holds only while native rebuilds stay off", () => {
  // The tar override also reaches node-gyp, whose header download (node-gyp/lib/install.js) pipes
  // into tar.extract() as a stream, the form tar 8 does not have. Neither switch below lets
  // electron-builder run a rebuild.
  assert.equal(pkg.build.npmRebuild, false);
  assert.equal("nodeGypRebuild" in pkg.build, false);
});

test("package.json has no install hooks", () => {
  for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
    assert.equal(hook in pkg.scripts, false, hook);
  }
});

test("package.json names the product", () => {
  assert.equal(pkg.productName, "VIKI Agent");
  assert.equal(pkg.name, "viki-agent-desktop");
  assert.equal(pkg.private, true);
});

test("APP_ID matches package.json's build.appId", () => {
  assert.equal(APP_ID, pkg.build.appId);
});

const npmrc = readFileSync(join(DESKTOP_ROOT, ".npmrc"), "utf8");

test(".npmrc pins the supply-chain gates", () => {
  assert.match(npmrc, /^ignore-scripts=true$/m);
  assert.match(npmrc, /^save-exact=true$/m);
  assert.match(npmrc, /^before=2026-12-29T17:00:00Z$/m);
});
