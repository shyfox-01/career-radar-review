import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// The Ollama the user installed, started the way they would start it themselves: the
// Windows tray app or the macOS app, else `ollama serve`. Nothing is downloaded or
// installed. An app opened from the Finder gets a PATH without Homebrew's folders, so on a
// Mac the usual command-line locations are tried by full path first.
export function findOllamaLauncher({
  env = process.env,
  platform = process.platform,
  exists = existsSync,
} = {}) {
  if (platform === "win32" && env.LOCALAPPDATA) {
    const folder = path.join(env.LOCALAPPDATA, "Programs", "Ollama");
    if (exists(path.join(folder, "ollama app.exe")))
      return { command: path.join(folder, "ollama app.exe"), args: [] };
    if (exists(path.join(folder, "ollama.exe")))
      return { command: path.join(folder, "ollama.exe"), args: ["serve"] };
  }
  if (platform === "darwin") {
    const apps = ["/Applications/Ollama.app"];
    if (env.HOME) apps.push(path.posix.join(env.HOME, "Applications", "Ollama.app"));
    const installedApp = apps.find((app) => exists(app));
    if (installedApp) return { command: "open", args: ["-a", installedApp] };
    const cli = ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"].find((file) => exists(file));
    if (cli) return { command: cli, args: ["serve"] };
  }
  return { command: "ollama", args: ["serve"] };
}

// Detached, without a shell and with fixed arguments, so Ollama keeps running for the
// user's other tools after Career Radar closes.
export function launchOllama(launcher = findOllamaLauncher(), { spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(launcher.command, launcher.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      });
    } catch {
      resolve(false);
      return;
    }
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref?.();
      resolve(true);
    });
  });
}
