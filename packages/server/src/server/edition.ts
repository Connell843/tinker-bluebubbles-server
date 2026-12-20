import path from "path";
import type { App } from "electron";

/**
 * Set at build time by webpack from the BB_EDITION environment variable ("beta" for a beta build).
 * Undefined when the code isn't built through webpack, which reads as the stable edition.
 */
declare const __BB_EDITION__: string | undefined;

/**
 * Which edition of the server this build is. The beta edition is meant to run beside a stable server on the same Mac
 * (normally in a second macOS user, which gives it its own Messages and Private API port), so everything that would
 * collide with the stable server gets its own value here: app identity, data folder, default port, launch agent.
 */
export const edition: "stable" | "beta" =
    typeof __BB_EDITION__ !== "undefined" && __BB_EDITION__ === "beta" ? "beta" : "stable";

export const isBeta = edition === "beta";

/** The name shown in the window title, tray and dialogs. */
export const editionName = isBeta ? "BlueBubbles Beta" : "BlueBubbles";

/** The macOS bundle identifier. Must match `appId` in scripts/electron-builder-config.js. */
export const bundleId = isBeta ? "com.BlueBubbles.BlueBubbles-Server.beta" : "com.BlueBubbles.BlueBubbles-Server";

/** The label of the launch agent used for "Auto Start" (Launch Agent). */
export const launchAgentLabel = isBeta ? "com.bluebubbles.server.beta" : "com.bluebubbles.server";

/** The port the server listens on until it's changed in settings. */
export const defaultSocketPort = isBeta ? 1235 : 1234;

/** The YAML file in the home folder that the server reads startup arguments from. */
export const configFileName = isBeta ? "bluebubbles-beta.yml" : "bluebubbles.yml";

/**
 * Points Electron's user data folder at this edition's own. Stable keeps the path it has always had; the beta gets
 * "bluebubbles-server-beta" beside it, so its settings, database, logs and single-instance lock never touch the stable
 * server's. Safe to call more than once.
 */
export const applyUserDataPath = (app: App) => {
    if (isBeta) {
        app.setPath("userData", path.join(app.getPath("appData"), "bluebubbles-server-beta"));
    } else {
        app.setPath("userData", app.getPath("userData").replace("@bluebubbles/server", "bluebubbles-server"));
    }
};
