// The installed Windows app updates itself from the project's GitHub releases: it checks
// once at start-up, downloads a newer installer in the background and runs it when the app
// quits. A portable exe cannot replace itself, a build run from source has no update feed,
// and on macOS electron-updater relies on Squirrel.Mac, which accepts only apps signed with
// a Developer ID certificate.

// Windows shows a notification only for the app ID its Start menu shortcut carries, which
// the installer takes from build.appId in package.json.
export const APP_ID = "io.github.shyfox01.careerradar";

// electron-updater sends a random ID kept on this computer with every check, so a release
// can be rolled out to a share of installs. Sending a constant instead keeps GitHub from
// linking one computer's checks together; rollouts are not used.
const ANONYMOUS_INSTALL_ID = "00000000-0000-0000-0000-000000000000";

export function shouldCheckForUpdates({ platform, isPackaged, portableDirectory, isSmokeTest }) {
  return Boolean(platform === "win32" && isPackaged && !portableDirectory && !isSmokeTest);
}

export function startUpdateChecks(updater, onDownloaded) {
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.requestHeaders = { ...updater.requestHeaders, "x-user-staging-id": ANONYMOUS_INSTALL_ID };
  // Being offline or having no release yet is not worth telling the user about; the next
  // start checks again. Without a listener the updater would throw these errors instead.
  updater.on("error", () => {});
  updater.on("update-downloaded", (info) => onDownloaded(info.version));
  return Promise.resolve()
    .then(() => updater.checkForUpdates())
    .then((result) => {
      result?.downloadPromise?.catch(() => {});
      return result;
    })
    .catch(() => null);
}
